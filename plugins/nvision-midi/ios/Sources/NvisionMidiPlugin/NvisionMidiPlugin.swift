import Foundation
import UIKit
import CoreAudioKit
import Capacitor

/// JavaScript bridge to CoreMIDI. The web side registers it as `NvisionMidi`.
///
/// Methods: listEndpoints, connect, disconnect, send, openBluetooth.
/// Events:  "midi" { messages: [[Int]] } for the channel messages of each incoming packet list,
///          "setupChanged" {} when a MIDI device is plugged in, paired or removed.
@objc(NvisionMidiPlugin)
public class NvisionMidiPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NvisionMidiPlugin"
    public let jsName = "NvisionMidi"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "listEndpoints", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "send", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openBluetooth", returnType: CAPPluginReturnPromise)
    ]

    private let engine = MidiEngine()

    override public func load() {
        engine.onMessages = { [weak self] messages in
            self?.notifyListeners("midi", data: ["messages": messages.map { $0.map { Int($0) } }])
        }
        engine.onSetupChanged = { [weak self] in
            self?.notifyListeners("setupChanged", data: [:])
        }
        // Create the MIDI client at launch, on the main thread, so hot-plugged devices are seen.
        DispatchQueue.main.async { [weak self] in
            try? self?.engine.start()
        }
    }

    @objc func listEndpoints(_ call: CAPPluginCall) {
        do {
            try engine.start()
            call.resolve([
                "sources": engine.sources().map { ["id": Int($0.id), "name": $0.name] },
                "destinations": engine.destinations().map { ["id": Int($0.id), "name": $0.name] },
                "connected": engine.isConnected
            ])
        } catch {
            call.reject(error.localizedDescription)
        }
    }

    @objc func connect(_ call: CAPPluginCall) {
        guard let sourceId = call.getInt("sourceId"), let destinationId = call.getInt("destinationId") else {
            call.reject("sourceId and destinationId are required")
            return
        }
        do {
            try engine.connect(sourceId: Int32(truncatingIfNeeded: sourceId), destinationId: Int32(truncatingIfNeeded: destinationId))
            call.resolve()
        } catch {
            call.reject(error.localizedDescription)
        }
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        engine.disconnect()
        call.resolve()
    }

    /// Sends channel messages in order with a fixed pause after each (0-50 ms).
    @objc func send(_ call: CAPPluginCall) {
        guard let rawMessages = call.getArray("messages"), !rawMessages.isEmpty, rawMessages.count <= 512 else {
            call.reject("messages must be 1 to 512 byte arrays")
            return
        }
        var messages: [[UInt8]] = []
        for raw in rawMessages {
            guard let message = bytes(raw as? [Any]) else {
                call.reject("messages must be arrays of bytes (0-255)")
                return
            }
            messages.append(message)
        }
        let interval = max(0, min(call.getInt("intervalMs") ?? 0, 50))
        engine.send(messages, intervalMs: interval) { error in
            if let error = error { call.reject(error.localizedDescription) } else { call.resolve() }
        }
    }

    /// Shows Apple's Bluetooth MIDI pairing screen (for adaptors such as a WIDI on the DIN ports).
    @objc func openBluetooth(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let host = self?.bridge?.viewController else {
                call.reject("The app window is not ready")
                return
            }
            let central = CABTMIDICentralViewController()
            central.navigationItem.rightBarButtonItem = UIBarButtonItem(
                barButtonSystemItem: .done, target: self, action: #selector(NvisionMidiPlugin.closeBluetooth))
            let nav = UINavigationController(rootViewController: central)
            nav.modalPresentationStyle = .formSheet
            host.present(nav, animated: true) { call.resolve() }
        }
    }

    @objc private func closeBluetooth() {
        bridge?.viewController?.dismiss(animated: true)
    }

    private func bytes(_ raw: [Any]?) -> [UInt8]? {
        guard let raw = raw, !raw.isEmpty else { return nil }
        var out: [UInt8] = []
        out.reserveCapacity(raw.count)
        for item in raw {
            guard let number = item as? NSNumber else { return nil }
            let value = number.intValue
            guard value >= 0 && value <= 255 else { return nil }
            out.append(UInt8(value))
        }
        return out
    }
}
