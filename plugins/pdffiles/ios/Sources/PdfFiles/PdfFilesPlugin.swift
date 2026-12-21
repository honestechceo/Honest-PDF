import Foundation
import UIKit
import Capacitor
import PDFKit
import Vision
import VisionKit

/// Files in and out of the app. Nothing here goes online.
/// save  { name, data (base64), password? } -> { done }   opens the share sheet (Save to Files, Mail, Print, AirDrop...)
/// stage { name, data, password? }          -> { url }    only writes the temporary copy (used by the build's self-test)
/// read  { url }                            -> { name, data }   a PDF that another app sent here with "Open in"
/// scan  {}                                 -> { pages: [{ data (JPEG base64), w, h, lines: [{ t, x, y, w, h }] }] }
///        Apple's document camera, then on-device text recognition so the PDF can be searched. Boxes are 0-1, origin bottom left.
@objc(PdfFilesPlugin)
public class PdfFilesPlugin: CAPPlugin, CAPBridgedPlugin, VNDocumentCameraViewControllerDelegate {
    public let identifier = "PdfFilesPlugin"
    public let jsName = "PdfFiles"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise)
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
        controller.dismiss(animated: true)
        guard let call = scanCall else { return }
        scanCall = nil
        let images = (0..<scan.pageCount).map { scan.imageOfPage(at: $0) }
        queue.async {
            var pages: [[String: Any]] = []
            for img in images {
                autoreleasepool {
                    let small = Self.fit(img, max: 2200)
                    guard let cg = small.cgImage, let jpg = small.jpegData(compressionQuality: 0.72) else { return }
                    pages.append(["data": jpg.base64EncodedString(), "w": cg.width, "h": cg.height, "lines": Self.words(cg)])
                }
            }
            call.resolve(["pages": pages])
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
