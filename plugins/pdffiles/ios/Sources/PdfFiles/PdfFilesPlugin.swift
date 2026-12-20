import Foundation
import UIKit
import Capacitor

/// Files in and out of the app. Nothing here goes online.
/// save  { name, data (base64) } -> { done }   opens the iPhone's share sheet (Save to Files, Mail, Print, AirDrop...)
/// stage { name, data }          -> { url }    only writes the temporary copy (used by the build's self-test)
/// read  { url }                 -> { name, data }   a PDF that another app sent here with "Open in"
@objc(PdfFilesPlugin)
public class PdfFilesPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PdfFilesPlugin"
    public let jsName = "PdfFiles"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise)
    ]
    private let queue = DispatchQueue(label: "pdf.files", qos: .userInitiated)
    private var folder: URL { FileManager.default.temporaryDirectory.appendingPathComponent("out", isDirectory: true) }

    private func write(_ call: CAPPluginCall, then: @escaping (URL) -> Void) {
        guard let text = call.getString("data"), let raw = call.getString("name") else { return call.reject("name and data are needed") }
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
                try data.write(to: url, options: [.atomic, .completeFileProtectionUnlessOpen])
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
}
