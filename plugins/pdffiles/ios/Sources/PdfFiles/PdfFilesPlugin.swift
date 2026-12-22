import Foundation
import UIKit
import Capacitor
import PDFKit
import Vision
import VisionKit
import CoreImage

/// Files in and out of the app. Nothing here goes online.
/// save  { name, data (base64), password? } -> { done }   opens the share sheet (Save to Files, Mail, Print, AirDrop...)
/// stage { name, data, password? }          -> { url }    only writes the temporary copy (used by the build's self-test)
/// read  { url }                            -> { name, data }   a PDF that another app sent here with "Open in"
/// scan  {}                                 -> { pages: [{ data (JPEG base64), w, h, lines: [{ t, x, y, w, h }] }] }
///        Apple's document camera, then on-device text recognition so the PDF can be searched. Boxes are 0-1, origin bottom left.
/// fix   { data, rot (0/90/180/270 clockwise), corners? [[x,y] x4: top left, top right, bottom right, bottom left; 0-1 from top left,
///         after turning], mode (color | gray | bw) } -> { data, w, h, lines }   a page fixed up after scanning
@objc(PdfFilesPlugin)
public class PdfFilesPlugin: CAPPlugin, CAPBridgedPlugin, VNDocumentCameraViewControllerDelegate {
    public let identifier = "PdfFilesPlugin"
    public let jsName = "PdfFiles"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fix", returnType: CAPPluginReturnPromise)
    ]
    private let queue = DispatchQueue(label: "pdf.files", qos: .userInitiated)
    private var folder: URL { FileManager.default.temporaryDirectory.appendingPathComponent("out", isDirectory: true) }
    private var scanCall: CAPPluginCall?

    private func write(_ call: CAPPluginCall, then: @escaping (URL) -> Void) {
        guard let text = call.getString("data"), let raw = call.getString("name") else { return call.reject("name and data are needed") }
        let password = call.getString("password") ?? ""
        queue.async {
            let bad = CharacterSet(charactersIn: "/\\:").union(.controlCharacters).union(.newlines)
            var name = raw.components(separatedBy: bad).joined(separator: "-")
            while name.hasPrefix(".") { name.removeFirst() }
            if name.isEmpty { name = "Edited.pdf" }
            guard let data = Data(base64Encoded: text) else { return call.reject("The file came through damaged") }
            do {
                try? FileManager.default.removeItem(at: self.folder)      // only the newest copy is kept
                try FileManager.default.createDirectory(at: self.folder, withIntermediateDirectories: true)
                let url = self.folder.appendingPathComponent(name)
                if password.isEmpty {
                    try data.write(to: url, options: [.atomic, .completeFileProtectionUnlessOpen])
                } else {
                    // a password is needed to open the file, and the same one to change it
                    guard let doc = PDFDocument(data: data),
                          doc.write(to: url, withOptions: [.userPasswordOption: password, .ownerPasswordOption: password])
                    else { return call.reject("The password couldn't be added to this file") }
                }
                then(url)
            } catch { call.reject(error.localizedDescription) }
        }
    }

    @objc func stage(_ call: CAPPluginCall) {
        write(call) { call.resolve(["url": $0.absoluteString]) }
    }

    @objc func save(_ call: CAPPluginCall) {
        write(call) { url in
            DispatchQueue.main.async {
                guard let host = self.bridge?.viewController else { return call.reject("No screen to show the share sheet on") }
                let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
                sheet.completionWithItemsHandler = { _, done, _, error in
                    if let error = error, !done { call.reject(error.localizedDescription) } else { call.resolve(["done": done]) }
                }
                if let pop = sheet.popoverPresentationController {        // an iPad needs to know where it points
                    pop.sourceView = host.view
                    pop.sourceRect = CGRect(x: host.view.bounds.maxX - 50, y: host.view.safeAreaInsets.top + 44, width: 1, height: 1)
                }
                host.present(sheet, animated: true)
            }
        }
    }

    @objc func read(_ call: CAPPluginCall) {
        guard let text = call.getString("url"), let url = URL(string: text), url.isFileURL else { return call.reject("Not a file") }
        queue.async {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            do {
                let data = try Data(contentsOf: url)
                if url.deletingLastPathComponent().lastPathComponent == "Inbox" { try? FileManager.default.removeItem(at: url) }   // iOS's copy; the app keeps its own
                call.resolve(["name": url.lastPathComponent, "data": data.base64EncodedString()])
            } catch { call.reject(error.localizedDescription) }
        }
    }

    // MARK: scanning

    @objc func scan(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard VNDocumentCameraViewController.isSupported else { return call.reject("This device can't scan documents") }
            guard let host = self.bridge?.viewController, self.scanCall == nil else { return call.reject("A scan is already open") }
            self.scanCall = call
            let cam = VNDocumentCameraViewController()
            cam.delegate = self
            host.present(cam, animated: true)
        }
    }

    public func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
        controller.dismiss(animated: true)
        scanCall?.resolve(["pages": [Any]()]); scanCall = nil
    }

    public func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) {
        controller.dismiss(animated: true)
        scanCall?.reject(error.localizedDescription); scanCall = nil
    }

    public func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
        // close the camera first, then take the pages one at a time in the background:
        // auto-capture can collect many full-size photos, and holding them all at once froze the phone
        guard let call = scanCall else { return controller.dismiss(animated: true) }
        scanCall = nil
        let total = scan.pageCount
        notifyListeners("scanProgress", data: ["done": 0, "total": total])
        controller.dismiss(animated: true) {
            self.queue.async {
                var pages: [[String: Any]] = []
                for i in 0..<total {
                    autoreleasepool {
                        let small = Self.fit(scan.imageOfPage(at: i), max: 2200)
                        guard let cg = small.cgImage, let jpg = small.jpegData(compressionQuality: 0.72) else { return }
                        pages.append(["data": jpg.base64EncodedString(), "w": cg.width, "h": cg.height, "lines": Self.words(cg)])
                    }
                    self.notifyListeners("scanProgress", data: ["done": i + 1, "total": total])
                }
                call.resolve(["pages": pages])
            }
        }
    }

    private let ci = CIContext()

    @objc func fix(_ call: CAPPluginCall) {
        guard let text = call.getString("data"), let raw = Data(base64Encoded: text), let src = UIImage(data: raw)?.cgImage else { return call.reject("No picture") }
        let rot = call.getInt("rot") ?? 0, mode = call.getString("mode") ?? "color"
        let corners = (call.getArray("corners") ?? []).compactMap { ($0 as? [Any])?.compactMap { ($0 as? NSNumber)?.doubleValue } }
        queue.async {
            var img = CIImage(cgImage: src)
            switch ((rot % 360) + 360) % 360 {                       // turned clockwise, as the preview shows it
            case 90: img = img.oriented(.right)
            case 180: img = img.oriented(.down)
            case 270: img = img.oriented(.left)
            default: break
            }
            img = img.transformed(by: CGAffineTransform(translationX: -img.extent.minX, y: -img.extent.minY))
            let W = img.extent.width, H = img.extent.height
            if corners.count == 4, corners.allSatisfy({ $0.count == 2 }) {
                let v = { (c: [Double]) in CIVector(x: CGFloat(c[0]) * W, y: (1 - CGFloat(c[1])) * H) }   // Core Image counts from the bottom
                if let f = CIFilter(name: "CIPerspectiveCorrection") {
                    f.setValue(img, forKey: kCIInputImageKey)
                    f.setValue(v(corners[0]), forKey: "inputTopLeft"); f.setValue(v(corners[1]), forKey: "inputTopRight")
                    f.setValue(v(corners[2]), forKey: "inputBottomRight"); f.setValue(v(corners[3]), forKey: "inputBottomLeft")
                    if let out = f.outputImage { img = out }
                }
            }
            if mode == "gray" || mode == "bw", let f = CIFilter(name: "CIColorControls") {
                f.setValue(img, forKey: kCIInputImageKey)
                f.setValue(0, forKey: kCIInputSaturationKey)
                f.setValue(mode == "bw" ? 1.7 : 1.05, forKey: kCIInputContrastKey)
                f.setValue(mode == "bw" ? 0.08 : 0.02, forKey: kCIInputBrightnessKey)
                if let out = f.outputImage { img = out }
            }
            let box = img.extent.integral
            guard box.width >= 8, box.height >= 8, let cg = self.ci.createCGImage(img, from: box),
                  let jpg = UIImage(cgImage: cg).jpegData(compressionQuality: 0.75) else { return call.reject("The page couldn't be adjusted") }
            call.resolve(["data": jpg.base64EncodedString(), "w": cg.width, "h": cg.height, "lines": Self.words(cg)])
        }
    }

    private static func fit(_ img: UIImage, max side: CGFloat) -> UIImage {
        let k = min(1, side / max(img.size.width, img.size.height))
        let size = CGSize(width: floor(img.size.width * k), height: floor(img.size.height * k))
        let f = UIGraphicsImageRendererFormat.default(); f.scale = 1; f.opaque = true
        return UIGraphicsImageRenderer(size: size, format: f).image { _ in img.draw(in: CGRect(origin: .zero, size: size)) }
    }

    private static func words(_ cg: CGImage) -> [[String: Any]] {
        let req = VNRecognizeTextRequest()
        req.recognitionLevel = .accurate
        req.usesLanguageCorrection = true
        do { try VNImageRequestHandler(cgImage: cg, options: [:]).perform([req]) } catch { return [] }
        return (req.results ?? []).compactMap { o in
            guard let t = o.topCandidates(1).first?.string, !t.isEmpty else { return nil }
            let b = o.boundingBox
            return ["t": t, "x": b.minX, "y": b.minY, "w": b.width, "h": b.height]
        }
    }
}
