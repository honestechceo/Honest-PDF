import Foundation
import Capacitor
import StoreKit

/// Honest PDF Pro, a one-time purchase through Apple's StoreKit 2. Apple shows the payment sheet and takes the money.
/// products { ids } -> { products: [{ id, price }], off? }
/// buy { id }       -> { result: bought | pending | cancelled | unverified }
/// owned {}         -> { ids }   what this Apple account owns, from the phone's own records (no sign-in prompt)
/// restore {}       -> { ids }   asks Apple again; may ask the person to sign in
/// "bought" event   -> { id }    a purchase that finished outside the sheet (Ask to Buy, another device)
@objc(ProStorePlugin)
public class ProStorePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ProStorePlugin"
    public let jsName = "ProStore"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "products", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "buy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "owned", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restore", returnType: CAPPluginReturnPromise)
    ]
    private var updates: Task<Void, Never>?

    override public func load() {
        updates = Task { [weak self] in
            for await result in Transaction.updates {
                guard case .verified(let t) = result else { continue }
                await t.finish()
                if t.revocationDate == nil { self?.notifyListeners("bought", data: ["id": t.productID], retainUntilConsumed: true) }
            }
        }
    }

    deinit { updates?.cancel() }

    @objc func products(_ call: CAPPluginCall) {
        let ids = (call.getArray("ids") ?? []).compactMap { $0 as? String }
        guard AppStore.canMakePayments else { return call.resolve(["products": [[String: Any]](), "off": true]) }
        Task {
            do {
                let found = try await Product.products(for: ids)
                call.resolve(["products": found.map { ["id": $0.id, "price": $0.displayPrice] }])
            } catch { call.reject(error.localizedDescription) }
        }
    }

    @objc func buy(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { return call.reject("id is needed") }
        Task { @MainActor in
            do {
                guard let product = try await Product.products(for: [id]).first else { return call.reject("not for sale") }
                switch try await product.purchase() {
                case .success(.verified(let t)):
                    await t.finish()        // a one-time unlock: nothing to hand over, the record stays with the Apple account
                    call.resolve(["result": "bought", "id": t.productID])
                case .success(.unverified): call.resolve(["result": "unverified"])
                case .pending: call.resolve(["result": "pending"])
                case .userCancelled: call.resolve(["result": "cancelled"])
                @unknown default: call.resolve(["result": "cancelled"])
                }
            } catch { call.reject(error.localizedDescription) }
        }
    }

    private func mine() async -> [String] {
        var ids: [String] = []
        for await result in Transaction.currentEntitlements {
            if case .verified(let t) = result, t.revocationDate == nil { ids.append(t.productID) }
        }
        return ids
    }

    @objc func owned(_ call: CAPPluginCall) {
        Task { call.resolve(["ids": await mine()]) }
    }

    @objc func restore(_ call: CAPPluginCall) {
        Task {
            do { try await AppStore.sync() } catch { return call.reject(error.localizedDescription) }
            call.resolve(["ids": await mine()])
        }
    }
}
