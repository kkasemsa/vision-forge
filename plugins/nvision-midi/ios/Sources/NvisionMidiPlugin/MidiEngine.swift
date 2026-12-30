import Foundation
import CoreMIDI

enum MidiError: Error, LocalizedError {
    case coreMidi(String, OSStatus)
    case notConnected
    case endpointNotFound
    case badMessage(String)

    var errorDescription: String? {
        switch self {
        case .coreMidi(let call, let status): return "\(call) failed (\(status))"
        case .notConnected: return "No MIDI device is connected"
        case .endpointNotFound: return "That MIDI port is no longer available"
        case .badMessage(let why): return why
        }
    }
}

struct MidiEndpoint {
    let id: Int32
    let name: String
    let ref: MIDIEndpointRef
}

/// CoreMIDI access for one device: lists ports, connects one input and one output, sends channel
/// messages, and splits the incoming byte stream into complete channel messages.
///
/// The n/vision neither sends nor accepts System Exclusive, so SysEx is skipped on the way in and
/// refused on the way out. Real-time bytes (clock, active sensing) are dropped: the unit sends
/// active sensing several times a second, which would only flood the web side.
///
/// It uses the byte-stream packet API (MIDIPacketList); Xcode marks two of these calls as
/// deprecated, which is only a warning.
final class MidiEngine {
    /// Complete channel messages (2 or 3 bytes each) from one incoming packet list.
    var onMessages: (([[UInt8]]) -> Void)?
    var onSetupChanged: (() -> Void)?

    private var client = MIDIClientRef()
    private var inPort = MIDIPortRef()
    private var outPort = MIDIPortRef()
    private var source: MIDIEndpointRef = 0
    private var destination: MIDIEndpointRef = 0
    private var started = false

    // Parser state. CoreMIDI calls the input block on one thread at a time.
    private var status: UInt8 = 0
    private var data: [UInt8] = []
    private var inSysex = false

    // Sends run one at a time, off the main thread, so pacing sleeps never block the UI.
    private let sendQueue = DispatchQueue(label: "net.kktp.visionforge.midi.send")

    /// Creates the CoreMIDI client. This must happen on the main thread: CoreMIDI delivers
    /// device changes through the run loop of the thread that created the client, and a
    /// background queue has none, so a device plugged in after launch would never appear.
    func start() throws {
        if started { return }
        var failure: MidiError?
        let create = {
            if self.started { return }
            var status = MIDIClientCreateWithBlock("VisionForge" as CFString, &self.client) { [weak self] notification in
                if notification.pointee.messageID == .msgSetupChanged {
                    self?.onSetupChanged?()
                }
            }
            guard status == noErr else { failure = .coreMidi("MIDIClientCreate", status); return }

            status = MIDIInputPortCreateWithBlock(self.client, "VisionForge In" as CFString, &self.inPort) { [weak self] packetList, _ in
                self?.receive(packetList)
            }
            guard status == noErr else { failure = .coreMidi("MIDIInputPortCreate", status); return }

            status = MIDIOutputPortCreate(self.client, "VisionForge Out" as CFString, &self.outPort)
            guard status == noErr else { failure = .coreMidi("MIDIOutputPortCreate", status); return }
            self.started = true
        }
        if Thread.isMainThread { create() } else { DispatchQueue.main.sync(execute: create) }
        if let failure = failure { throw failure }
    }

    // MARK: Ports

    func sources() -> [MidiEndpoint] {
        (0..<MIDIGetNumberOfSources()).compactMap { endpoint(MIDIGetSource($0)) }
    }

    func destinations() -> [MidiEndpoint] {
        (0..<MIDIGetNumberOfDestinations()).compactMap { endpoint(MIDIGetDestination($0)) }
    }

    private func endpoint(_ ref: MIDIEndpointRef) -> MidiEndpoint? {
        guard ref != 0 else { return nil }
        var id: Int32 = 0
        MIDIObjectGetIntegerProperty(ref, kMIDIPropertyUniqueID, &id)
        var cfName: Unmanaged<CFString>?
        var name = "Unknown"
        if MIDIObjectGetStringProperty(ref, kMIDIPropertyDisplayName, &cfName) == noErr, let value = cfName?.takeRetainedValue() {
            name = value as String
        }
        return MidiEndpoint(id: id, name: name, ref: ref)
    }

    var isConnected: Bool { source != 0 && destination != 0 }

    func connect(sourceId: Int32, destinationId: Int32) throws {
        try start()
        guard let src = sources().first(where: { $0.id == sourceId }),
              let dst = destinations().first(where: { $0.id == destinationId }) else {
            throw MidiError.endpointNotFound
        }
        disconnect()
        let status = MIDIPortConnectSource(inPort, src.ref, nil)
        guard status == noErr else { throw MidiError.coreMidi("MIDIPortConnectSource", status) }
        source = src.ref
        destination = dst.ref
    }

    func disconnect() {
        if source != 0 { MIDIPortDisconnectSource(inPort, source) }
        source = 0
        destination = 0
        self.status = 0
        data.removeAll()
        inSysex = false
    }

    // MARK: Send

    /// Sends complete channel messages in order, sleeping `intervalMs` after each one.
    func send(_ messages: [[UInt8]], intervalMs: Int, completion: @escaping (Error?) -> Void) {
        sendQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                for message in messages {
                    try self.sendNow(message)
                    if intervalMs > 0 { usleep(useconds_t(intervalMs * 1000)) }
                }
                completion(nil)
            } catch {
                completion(error)
            }
        }
    }

    private func sendNow(_ bytes: [UInt8]) throws {
        guard destination != 0 else { throw MidiError.notConnected }
        guard bytes.count == 2 || bytes.count == 3, let first = bytes.first, first >= 0x80, first < 0xF0,
              bytes.dropFirst().allSatisfy({ $0 < 0x80 }) else {
            throw MidiError.badMessage("Only channel messages (2 or 3 bytes) can be sent")
        }
        let capacity = MemoryLayout<MIDIPacketList>.size + bytes.count + 64
        let raw = UnsafeMutableRawPointer.allocate(byteCount: capacity, alignment: MemoryLayout<MIDIPacketList>.alignment)
        defer { raw.deallocate() }
        let list = raw.bindMemory(to: MIDIPacketList.self, capacity: 1)
        let packet = MIDIPacketListInit(list)
        // numericCast: the size parameters are ByteCount, whose Swift type differs between SDKs.
        _ = MIDIPacketListAdd(list, numericCast(capacity), packet, 0, numericCast(bytes.count), bytes)
        let status = MIDISend(outPort, destination, list)
        guard status == noErr else { throw MidiError.coreMidi("MIDISend", status) }
    }

    // MARK: Receive

    // MIDIPacketList layout: numPackets (UInt32) at 0, first packet at 4.
    // MIDIPacket layout: timeStamp (UInt64) at 0, length (UInt16) at 8, data at 10.
    // Packets are read through raw offsets because a packet can be longer than the 256-byte
    // `data` field Swift sees, and because packets are not 8-byte aligned.
    private func receive(_ packetList: UnsafePointer<MIDIPacketList>) {
        var complete: [[UInt8]] = []
        let count = Int(UnsafeRawPointer(packetList).loadUnaligned(as: UInt32.self))
        var packet = UnsafeRawPointer(packetList).advanced(by: 4)
        for _ in 0..<count {
            let length = Int(packet.loadUnaligned(fromByteOffset: 8, as: UInt16.self))
            let bytes = UnsafeRawBufferPointer(start: packet.advanced(by: 10), count: length)
            for byte in bytes {
                if let message = feed(byte) { complete.append(message) }
            }
            packet = UnsafeRawPointer(MIDIPacketNext(packet.assumingMemoryBound(to: MIDIPacket.self)))
        }
        if !complete.isEmpty { onMessages?(complete) }
    }

    /// Feeds one byte of the stream; returns a channel message when the byte completes one.
    private func feed(_ byte: UInt8) -> [UInt8]? {
        if byte >= 0xF8 { return nil }                       // real-time: may arrive anywhere
        if byte == 0xF0 { inSysex = true; status = 0; return nil }
        if byte == 0xF7 { inSysex = false; return nil }
        if byte >= 0xF1 { inSysex = false; status = 0; return nil }   // system common cancels running status
        if byte & 0x80 != 0 { inSysex = false; status = byte; data.removeAll(keepingCapacity: true); return nil }
        guard !inSysex, status != 0 else { return nil }
        data.append(byte)
        let kind = status & 0xF0
        let needed = (kind == 0xC0 || kind == 0xD0) ? 1 : 2
        guard data.count == needed else { return nil }
        let message = [status] + data
        data.removeAll(keepingCapacity: true)                // running status: the status byte stays
        return message
    }
}
