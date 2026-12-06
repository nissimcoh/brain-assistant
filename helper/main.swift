// Brain Helper: the small Mac app that holds macOS permissions for Calendar, Reminders, Contacts,
// the camera, and (through AppleScript) Notes and Messages. Brain (Node) can't get these permissions itself.
//
// One request per launch:  open -W -n -g -j -a "Brain Helper.app" --args --request <in.json> --response <out.json>
// Asking for the permissions (once, at the Mac):  --authorize --response <out.json>
//
// Built on the Mac by scripts/apple-setup.ts (swiftc, ad-hoc signed). No network, no files besides
// the request and response it is given (and, for the camera, the photo, the live-view or the guard-mode folder it is given,
// where live sound goes in and out). WhatsApp: it opens a chat with the text and presses Return (Accessibility).

import AppKit
import ApplicationServices
import AVFoundation
import Contacts
import CoreImage
import EventKit
import Foundation
import ImageIO
import Vision

let israel = TimeZone(identifier: "Asia/Jerusalem") ?? TimeZone.current

var gregorian: Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = israel
    return c
}

func isoOut(_ d: Date) -> String {
    let f = ISO8601DateFormatter()
    f.timeZone = israel
    f.formatOptions = [.withInternetDateTime]
    return f.string(from: d)
}

func dayOut(_ d: Date) -> String {
    let f = DateFormatter()
    f.calendar = Calendar(identifier: .gregorian)
    f.timeZone = israel
    f.locale = Locale(identifier: "en_US_POSIX")
    f.dateFormat = "yyyy-MM-dd"
    return f.string(from: d)
}

/// "2026-11-24T10:00" or "2026-11-24", in Israel time.
func parseLocal(_ s: String) -> Date? {
    let f = DateFormatter()
    f.calendar = Calendar(identifier: .gregorian)
    f.timeZone = israel
    f.locale = Locale(identifier: "en_US_POSIX")
    for format in ["yyyy-MM-dd'T'HH:mm", "yyyy-MM-dd"] {
        f.dateFormat = format
        if let d = f.date(from: s) { return d }
    }
    return nil
}

/// A value written from a completion handler (another thread) and read after waiting for it.
final class Box<T>: @unchecked Sendable {
    var value: T
    init(_ value: T) { self.value = value }
}

struct Failure: Error {
    let code: String
    let message: String
}

func ekStatus(_ type: EKEntityType) -> String {
    switch EKEventStore.authorizationStatus(for: type) {
    case .fullAccess: return "full"
    case .writeOnly: return "writeOnly"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "notDetermined"
    @unknown default: return "unknown"
    }
}

func contactsStatus() -> String {
    switch CNContactStore.authorizationStatus(for: .contacts) {
    case .authorized: return "full"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "notDetermined"
    @unknown default: return "unknown"
    }
}

func requestEventKit(_ store: EKEventStore, _ type: EKEntityType) -> Bool {
    let done = DispatchSemaphore(value: 0)
    let granted = Box(false)
    let handler: EKEventStoreRequestAccessCompletionHandler = { ok, _ in
        granted.value = ok
        done.signal()
    }
    if type == .event {
        store.requestFullAccessToEvents(completion: handler)
    } else {
        store.requestFullAccessToReminders(completion: handler)
    }
    done.wait()
    return granted.value
}

func requestContacts() -> Bool {
    let done = DispatchSemaphore(value: 0)
    let granted = Box(false)
    CNContactStore().requestAccess(for: .contacts) { ok, _ in
        granted.value = ok
        done.signal()
    }
    done.wait()
    return granted.value
}

/// AppleScript must run on the main thread.
func runAppleScript(_ source: String) throws -> String {
    let output = Box("")
    let failure = Box<Failure?>(nil)
    DispatchQueue.main.sync {
        var error: NSDictionary?
        guard let script = NSAppleScript(source: source) else {
            failure.value = Failure(code: "applescript", message: "script did not compile")
            return
        }
        let result = script.executeAndReturnError(&error)
        if let error = error {
            let number = (error[NSAppleScript.errorNumber] as? NSNumber)?.intValue ?? 0
            let message = (error[NSAppleScript.errorMessage] as? String) ?? "\(error)"
            // -1743: the user hasn't allowed Brain Helper to control that app (Privacy → Automation).
            failure.value = Failure(code: number == -1743 ? "automation-denied" : "applescript", message: "\(number): \(message)")
            return
        }
        output.value = result.stringValue ?? ""
    }
    if let f = failure.value { throw f }
    return output.value
}

func str(_ req: [String: Any], _ key: String) -> String {
    return (req[key] as? String) ?? ""
}

func needAccess(_ type: EKEntityType) throws {
    if ekStatus(type) != "full" {
        throw Failure(code: type == .event ? "no-calendar-access" : "no-reminders-access", message: ekStatus(type))
    }
}

// ------------------------------------------------------------------ operations

func calendars(_ store: EKEventStore) -> [[String: Any]] {
    let def = store.defaultCalendarForNewEvents?.calendarIdentifier
    return store.calendars(for: .event).map { c in
        [
            "id": c.calendarIdentifier,
            "title": c.title,
            "source": c.source?.title ?? "",
            "writable": c.allowsContentModifications,
            "default": c.calendarIdentifier == def,
        ]
    }
}

func events(_ req: [String: Any]) throws -> Any {
    try needAccess(.event)
    guard let from = parseLocal(str(req, "from")), let to = parseLocal(str(req, "to")) else {
        throw Failure(code: "bad-request", message: "from/to")
    }
    let store = EKEventStore()
    let predicate = store.predicateForEvents(withStart: from, end: to, calendars: nil)
    let found = store.events(matching: predicate).filter { $0.status != .canceled }
    let list: [[String: Any]] = found.map { e in
        let allDay = e.isAllDay
        return [
            "title": e.title ?? "",
            "start": allDay ? dayOut(e.startDate) : isoOut(e.startDate),
            "end": allDay ? dayOut(e.endDate) : isoOut(e.endDate),
            "allDay": allDay,
            "location": e.location ?? "",
            "calendar": e.calendar?.title ?? "",
        ]
    }
    return ["events": list, "calendars": calendars(store)]
}

func createEvent(_ req: [String: Any]) throws -> Any {
    try needAccess(.event)
    let store = EKEventStore()
    let event = EKEvent(eventStore: store)
    event.title = str(req, "title")
    if (req["allDay"] as? Bool) == true {
        guard let day = parseLocal(str(req, "date")) else { throw Failure(code: "bad-request", message: "date") }
        event.isAllDay = true
        event.startDate = day
        event.endDate = day
    } else {
        guard let start = parseLocal(str(req, "start")), let end = parseLocal(str(req, "end")) else {
            throw Failure(code: "bad-request", message: "start/end")
        }
        event.startDate = start
        event.endDate = end
    }
    let location = str(req, "location")
    if !location.isEmpty { event.location = location }
    let notes = str(req, "notes")
    if !notes.isEmpty { event.notes = notes }
    let calendarId = str(req, "calendar")
    if !calendarId.isEmpty, let c = store.calendar(withIdentifier: calendarId) {
        event.calendar = c
    } else if let c = store.defaultCalendarForNewEvents {
        event.calendar = c
    } else {
        throw Failure(code: "no-calendar", message: "no default calendar")
    }
    try store.save(event, span: .thisEvent, commit: true)
    return ["id": event.eventIdentifier ?? "", "calendar": event.calendar?.title ?? ""]
}

func reminderLists(_ store: EKEventStore) -> [[String: Any]] {
    let def = store.defaultCalendarForNewReminders()?.calendarIdentifier
    return store.calendars(for: .reminder).map { c in
        ["id": c.calendarIdentifier, "title": c.title, "default": c.calendarIdentifier == def]
    }
}

func reminders(_ req: [String: Any]) throws -> Any {
    try needAccess(.reminder)
    let store = EKEventStore()
    var lists: [EKCalendar]? = nil
    let listId = str(req, "list")
    if !listId.isEmpty, let c = store.calendar(withIdentifier: listId) { lists = [c] }
    let predicate = store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: lists)
    let done = DispatchSemaphore(value: 0)
    let found = Box<[EKReminder]>([])
    _ = store.fetchReminders(matching: predicate) { items in
        found.value = items ?? []
        done.signal()
    }
    done.wait()
    let list: [[String: Any]] = found.value.map { r in
        var due = ""
        if let comps = r.dueDateComponents, let date = gregorian.date(from: comps) {
            due = comps.hour == nil ? dayOut(date) : isoOut(date)
        }
        return [
            "id": r.calendarItemIdentifier,
            "title": r.title ?? "",
            "due": due,
            "list": r.calendar?.title ?? "",
            "notes": r.notes ?? "",
        ]
    }
    return ["reminders": list, "lists": reminderLists(store)]
}

func createReminder(_ req: [String: Any]) throws -> Any {
    try needAccess(.reminder)
    let store = EKEventStore()
    let reminder = EKReminder(eventStore: store)
    reminder.title = str(req, "title")
    let listId = str(req, "list")
    if !listId.isEmpty, let c = store.calendar(withIdentifier: listId) {
        reminder.calendar = c
    } else if let c = store.defaultCalendarForNewReminders() {
        reminder.calendar = c
    } else {
        throw Failure(code: "no-list", message: "no default reminders list")
    }
    let due = str(req, "due")
    if !due.isEmpty {
        guard let date = parseLocal(due) else { throw Failure(code: "bad-request", message: "due") }
        let withTime = due.contains("T")
        let units: Set<Calendar.Component> = withTime ? [.year, .month, .day, .hour, .minute] : [.year, .month, .day]
        var comps = gregorian.dateComponents(units, from: date)
        comps.timeZone = israel
        reminder.dueDateComponents = comps
        // An alarm makes the iPhone (and the Mac) ring at that time.
        if withTime { reminder.addAlarm(EKAlarm(absoluteDate: date)) }
    }
    let notes = str(req, "notes")
    if !notes.isEmpty { reminder.notes = notes }
    try store.save(reminder, commit: true)
    return ["id": reminder.calendarItemIdentifier, "list": reminder.calendar?.title ?? ""]
}

func completeReminder(_ req: [String: Any]) throws -> Any {
    try needAccess(.reminder)
    let store = EKEventStore()
    guard let reminder = store.calendarItem(withIdentifier: str(req, "id")) as? EKReminder else {
        throw Failure(code: "not-found", message: "reminder")
    }
    reminder.isCompleted = true
    try store.save(reminder, commit: true)
    return ["title": reminder.title ?? ""]
}

func contacts(_ req: [String: Any]) throws -> Any {
    if contactsStatus() != "full" { throw Failure(code: "no-contacts-access", message: contactsStatus()) }
    let store = CNContactStore()
    let keys: [CNKeyDescriptor] = [
        CNContactFormatter.descriptorForRequiredKeys(for: .fullName),
        CNContactNicknameKey as CNKeyDescriptor,
        CNContactOrganizationNameKey as CNKeyDescriptor,
        CNContactPhoneNumbersKey as CNKeyDescriptor,
        CNContactEmailAddressesKey as CNKeyDescriptor,
    ]
    let predicate = CNContact.predicateForContacts(matchingName: str(req, "name"))
    let found = try store.unifiedContacts(matching: predicate, keysToFetch: keys)
    let list: [[String: Any]] = found.prefix(10).map { c in
        let name = CNContactFormatter.string(from: c, style: .fullName) ?? ""
        return [
            "name": name.isEmpty ? c.organizationName : name,
            "nickname": c.nickname,
            "phones": c.phoneNumbers.map { p in
                ["label": CNLabeledValue<NSString>.localizedString(forLabel: p.label ?? ""), "number": p.value.stringValue]
            },
            "emails": c.emailAddresses.map { e in
                ["label": CNLabeledValue<NSString>.localizedString(forLabel: e.label ?? ""), "email": e.value as String]
            },
        ]
    }
    return ["contacts": list]
}

// ------------------------------------------------------------------ camera
// macOS turns on the green light next to the camera whenever it's in use. Nothing here can turn that off.

func cameraStatus() -> String {
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized: return "full"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "notDetermined"
    @unknown default: return "unknown"
    }
}

func requestCamera() -> Bool {
    let done = DispatchSemaphore(value: 0)
    let granted = Box(false)
    AVCaptureDevice.requestAccess(for: .video) { ok in
        granted.value = ok
        done.signal()
    }
    done.wait()
    return granted.value
}

// ------------------------------------------------------------------ microphone and speakers (live view)
// macOS shows the orange microphone indicator whenever the microphone is in use. Nothing here can turn that off.

func micStatus() -> String {
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: return "full"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "notDetermined"
    @unknown default: return "unknown"
    }
}

func requestMic() -> Bool {
    let done = DispatchSemaphore(value: 0)
    let granted = Box(false)
    AVCaptureDevice.requestAccess(for: .audio) { ok in
        granted.value = ok
        done.signal()
    }
    done.wait()
    return granted.value
}

/// Sound for the live view. Listening: the Mac's microphone is appended to <dir>/audio.pcm.
/// Talking: what the phone says arrives as <dir>/talk/*.pcm and plays on the Mac's speakers.
/// Both are 16 kHz, mono, 16-bit little-endian. Nothing is kept: the folder is deleted when the view ends.
final class LiveAudio {
    let engine = AVAudioEngine()
    let player = AVAudioPlayerNode()
    let pcm16 = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
    let float16k = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
    let talkDir: String
    var out: FileHandle?
    var converter: AVAudioConverter?
    let listening: Bool
    // Measurements for the app's "technical details": where sound stops, if it does.
    let micBytes = Box(0)
    let firstMic = Box<Date?>(nil)
    let talkPlayed = Box(0)
    let talkBytes = Box(0)
    /** The loudest sample since the last measurement, 0–1: zero means macOS is giving silence. */
    let peak = Box(Float(0))
    var inputName = ""
    var echoCancelling = false

    init(dir: String, listen: Bool, cancelEcho: Bool) throws {
        listening = listen
        talkDir = (dir as NSString).appendingPathComponent("talk")
        // Listening and talking at once: Apple's voice processing removes what this engine plays (the phone's voice)
        // from what the microphone hears, like a phone call. Set before anything reads the input's format.
        if listen && cancelEcho {
            do {
                try engine.inputNode.setVoiceProcessingEnabled(true)
                // Other sound on the Mac (music, a video) stays at its volume.
                engine.inputNode.voiceProcessingOtherAudioDuckingConfiguration =
                    AVAudioVoiceProcessingOtherAudioDuckingConfiguration(enableAdvancedDucking: false, duckingLevel: .min)
                echoCancelling = true
            } catch {
                echoCancelling = false
            }
        }
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: float16k)
        if listen {
            let path = (dir as NSString).appendingPathComponent("audio.pcm")
            FileManager.default.createFile(atPath: path, contents: nil, attributes: [.posixPermissions: 0o600])
            out = FileHandle(forWritingAtPath: path)
            let input = engine.inputNode
            let inFormat = input.outputFormat(forBus: 0)
            inputName = AVCaptureDevice.default(for: .audio)?.localizedName ?? ""
            guard inFormat.sampleRate > 0, inFormat.channelCount > 0 else {
                throw Failure(code: "mic-unavailable", message: "no microphone")
            }
            // No format of our own: the tap takes whatever the input really gives (voice processing changes its rate
            // and channels, and a format that doesn't match stops the whole helper). The converter follows it.
            input.installTap(onBus: 0, bufferSize: 4096, format: nil) { [weak self] buffer, _ in
                self?.write(buffer)
            }
        }
        engine.prepare()
        do {
            try engine.start()
        } catch where echoCancelling {
            // Voice processing refused on this Mac: sound without it rather than no sound.
            engine.stop()
            try? engine.inputNode.setVoiceProcessingEnabled(false)
            echoCancelling = false
            engine.prepare()
            try engine.start()
        }
        player.play()
    }

    func write(_ buffer: AVAudioPCMBuffer) {
        guard let out = out, buffer.format.sampleRate > 0 else { return }
        if converter == nil || converter!.inputFormat != buffer.format {
            converter = AVAudioConverter(from: buffer.format, to: pcm16)
            // Several channels (voice processing can give more than one): the first is the voice.
            if buffer.format.channelCount > 1 { converter?.channelMap = [0] }
        }
        guard let converter = converter else { return }
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * 16000 / buffer.format.sampleRate + 32)
        guard let converted = AVAudioPCMBuffer(pcmFormat: pcm16, frameCapacity: capacity) else { return }
        let given = Box(false)
        var error: NSError?
        _ = converter.convert(to: converted, error: &error) { _, status in
            if given.value {
                status.pointee = .noDataNow
                return nil
            }
            given.value = true
            status.pointee = .haveData
            return buffer
        }
        guard error == nil, converted.frameLength > 0, let channels = converted.int16ChannelData else { return }
        out.write(Data(bytes: channels[0], count: Int(converted.frameLength) * 2))
        if firstMic.value == nil { firstMic.value = Date() }
        if let raw = buffer.floatChannelData?[0] {
            var p: Float = 0
            for i in 0..<Int(buffer.frameLength) { p = max(p, abs(raw[i])) }
            peak.value = max(peak.value, p)
        }
        micBytes.value += Int(converted.frameLength) * 2
    }

    /// Plays what the phone sent since the last call. Each file is removed once read.
    func playTalk() {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: talkDir) else { return }
        for name in names.filter({ $0.hasSuffix(".pcm") }).sorted() {
            let path = (talkDir as NSString).appendingPathComponent(name)
            guard let data = fm.contents(atPath: path) else { continue }
            _ = try? fm.removeItem(atPath: path)
            let frames = data.count / 2
            guard frames > 0, let buf = AVAudioPCMBuffer(pcmFormat: float16k, frameCapacity: AVAudioFrameCount(frames)),
                  let dst = buf.floatChannelData?[0] else { continue }
            buf.frameLength = AVAudioFrameCount(frames)
            data.withUnsafeBytes { raw in
                let src = raw.bindMemory(to: Int16.self)
                for i in 0..<frames { dst[i] = Float(Int16(littleEndian: src[i])) / 32768 }
            }
            player.scheduleBuffer(buf, completionHandler: nil)
            talkPlayed.value += 1
            talkBytes.value += data.count
        }
    }

    func stop() {
        if listening { engine.inputNode.removeTap(onBus: 0) }
        player.stop()
        engine.stop()
        try? out?.close()
        out = nil
    }
}

/// Frames from the built-in camera, as JPEG. The handler returns false to stop receiving them.
final class FrameGrabber: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    let session = AVCaptureSession()
    let queue = DispatchQueue(label: "brain.camera")
    let context = CIContext()
    let quality: Double
    let maxWidth: Double
    let handler: Box<((Data) -> Bool)?>
    /// Asked first, for every frame: false skips it before any work (the camera sends ~30 a second).
    let gate: (() -> Bool)?
    /// Looks at the picture before it becomes a JPEG: false drops it (guard mode keeps only frames that matter).
    let inspect: ((CIImage) -> Bool)?

    init(quality: Double, maxWidth: Double, gate: (() -> Bool)? = nil, inspect: ((CIImage) -> Bool)? = nil,
         handler: @escaping (Data) -> Bool) {
        self.quality = quality
        self.maxWidth = maxWidth
        self.gate = gate
        self.inspect = inspect
        self.handler = Box(handler)
        super.init()
    }

    func start() throws {
        if cameraStatus() != "full" {
            throw Failure(code: "camera-denied", message: "no camera permission")
        }
        // The Mac's own camera, not an iPhone nearby (Continuity Camera) that macOS may prefer.
        let builtIn = AVCaptureDevice.DiscoverySession(
            deviceTypes: [.builtInWideAngleCamera], mediaType: .video, position: .unspecified
        ).devices.first
        guard let device = builtIn ?? AVCaptureDevice.default(for: .video) else {
            throw Failure(code: "camera-unavailable", message: "no camera (is the lid closed?)")
        }
        let input: AVCaptureDeviceInput
        do { input = try AVCaptureDeviceInput(device: device) } catch {
            throw Failure(code: "camera-busy", message: "\(error.localizedDescription)")
        }
        session.beginConfiguration()
        session.sessionPreset = .high
        guard session.canAddInput(input) else {
            session.commitConfiguration()
            throw Failure(code: "camera-busy", message: "camera in use")
        }
        session.addInput(input)
        let output = AVCaptureVideoDataOutput()
        output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
        output.alwaysDiscardsLateVideoFrames = true
        output.setSampleBufferDelegate(self, queue: queue)
        guard session.canAddOutput(output) else {
            session.commitConfiguration()
            throw Failure(code: "camera-busy", message: "no video output")
        }
        session.addOutput(output)
        session.commitConfiguration()
        session.startRunning()
    }

    func stop() {
        handler.value = nil
        if session.isRunning { session.stopRunning() }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let take = handler.value, let pixels = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        if let gate = gate, !gate() { return }
        var image = CIImage(cvPixelBuffer: pixels)
        if let inspect = inspect, !inspect(image) { return }
        let scale = min(1.0, maxWidth / Double(image.extent.width))
        if scale < 1.0 { image = image.transformed(by: CGAffineTransform(scaleX: scale, y: scale)) }
        let key = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let jpeg = context.jpegRepresentation(of: image, colorSpace: space, options: [key: quality])
        else { return }
        if !take(jpeg) { handler.value = nil }
    }
}

/// One photo. The first frames are dark while the camera adjusts, so it waits a moment.
func cameraPhoto(_ req: [String: Any]) throws -> Any {
    let path = str(req, "output")
    if path.isEmpty { throw Failure(code: "bad-request", message: "no output") }
    let done = DispatchSemaphore(value: 0)
    let photo = Box<Data?>(nil)
    let started = Date()
    let frames = Box(0)
    let grabber = FrameGrabber(quality: 0.85, maxWidth: 1600) { jpeg in
        frames.value += 1
        if frames.value < 25 && Date().timeIntervalSince(started) < 2.0 { return true }
        photo.value = jpeg
        done.signal()
        return false
    }
    try grabber.start()
    let waited = done.wait(timeout: .now() + 12)
    grabber.stop()
    guard waited == .success, let jpeg = photo.value else {
        throw Failure(code: "camera-unavailable", message: "no picture from the camera")
    }
    guard FileManager.default.createFile(atPath: path, contents: jpeg, attributes: [.posixPermissions: 0o600]) else {
        throw Failure(code: "error", message: "could not save the photo")
    }
    return ["bytes": jpeg.count]
}

/// Live view: the newest frame is kept as <dir>/frame.jpg until Brain writes <dir>/stop, stops touching
/// <dir>/alive (Brain is gone), or the time is up. Never longer than 10 minutes.
func cameraLive(_ req: [String: Any]) throws -> Any {
    let dir = str(req, "dir")
    if dir.isEmpty { throw Failure(code: "bad-request", message: "no dir") }
    let maxSeconds = min(600.0, max(5.0, (req["maxSeconds"] as? Double) ?? 300))
    let fps = min(10.0, max(1.0, (req["fps"] as? Double) ?? 5))
    let fm = FileManager.default
    let frame = (dir as NSString).appendingPathComponent("frame.jpg")
    let partial = (dir as NSString).appendingPathComponent("frame.part")
    let stopFile = (dir as NSString).appendingPathComponent("stop")
    let alive = (dir as NSString).appendingPathComponent("alive")
    let lastWrite = Box(Date.distantPast)
    let count = Box(0)
    let begun = Date()
    let gate: () -> Bool = {
        if Date().timeIntervalSince(lastWrite.value) < 1.0 / fps { return false }
        lastWrite.value = Date()
        return true
    }
    let grabber = FrameGrabber(quality: 0.6, maxWidth: 960, gate: gate) { jpeg in
        if fm.createFile(atPath: partial, contents: jpeg, attributes: [.posixPermissions: 0o600]) {
            _ = try? fm.removeItem(atPath: frame)
            _ = try? fm.moveItem(atPath: partial, toPath: frame)
            count.value += 1
        }
        return true
    }
    // Sound first, then the camera: the phone can talk as soon as the view opens.
    let wantListen = (req["listen"] as? Bool) ?? false
    let wantTalk = (req["talk"] as? Bool) ?? false
    var audio: LiveAudio? = nil
    var audioState = "off"
    if wantListen || wantTalk {
        let canListen = wantListen && micStatus() == "full"
        do {
            audio = try LiveAudio(dir: dir, listen: canListen, cancelEcho: wantTalk)
            audioState = wantListen && !canListen ? "mic-denied" : "on"
        } catch {
            audioState = "error: \(error.localizedDescription)"
        }
    }
    let audioReadyMs = Int(Date().timeIntervalSince(begun) * 1000)
    FileManager.default.createFile(atPath: (dir as NSString).appendingPathComponent("audio-state"), contents: Data(audioState.utf8),
                                   attributes: [.posixPermissions: 0o600])
    try grabber.start()
    let cameraReadyMs = Int(Date().timeIntervalSince(begun) * 1000)
    let statsFile = (dir as NSString).appendingPathComponent("audio-stats.json")
    var lastStats = Date.distantPast
    let started = Date()
    while true {
        Thread.sleep(forTimeInterval: 0.05)
        audio?.playTalk()
        if Date().timeIntervalSince(lastStats) >= 1 {
            lastStats = Date()
            let stats: [String: Any] = [
                "state": audioState,
                "mic": micStatus(),
                "input": audio?.inputName ?? "",
                "audioReadyMs": audioReadyMs,
                "cameraReadyMs": cameraReadyMs,
                "micBytes": audio?.micBytes.value ?? 0,
                "firstMicMs": audio?.firstMic.value.map { Int($0.timeIntervalSince(begun) * 1000) } ?? -1,
                "talkPlayed": audio?.talkPlayed.value ?? 0,
                "talkBytes": audio?.talkBytes.value ?? 0,
                "engineRunning": audio?.engine.isRunning ?? false,
                "peak": Double(audio?.peak.value ?? 0),
                "echo": audio?.echoCancelling ?? false,
            ]
            audio?.peak.value = 0
            if let data = try? JSONSerialization.data(withJSONObject: stats) {
                _ = fm.createFile(atPath: statsFile, contents: data, attributes: [.posixPermissions: 0o600])
            }
        }
        if fm.fileExists(atPath: stopFile) { break }
        if Date().timeIntervalSince(started) > maxSeconds { break }
        let touched = (try? fm.attributesOfItem(atPath: alive)[.modificationDate] as? Date) ?? started
        if Date().timeIntervalSince(touched) > 8 { break }
    }
    grabber.stop()
    audio?.stop()
    return ["frames": count.value, "seconds": Int(Date().timeIntervalSince(started)), "audio": audioState]
}

// ------------------------------------------------------------------ guard mode
// The camera stays on (its green light too) while guard mode is on. Pictures are kept only when something moved,
// and in "person" mode only when Vision, on this Mac, sees a person in them. Nothing leaves the Mac from here:
// Brain picks the pictures up from <dir>/events and sends a notification to the paired phone.

/// A 64×48 grayscale copy of the picture, for comparing one moment with the next.
func grayThumbnail(_ image: CIImage, context: CIContext) -> [UInt8]? {
    let w = 64, h = 48
    let extent = image.extent
    guard extent.width > 0, extent.height > 0 else { return nil }
    let small = image
        .transformed(by: CGAffineTransform(translationX: -extent.origin.x, y: -extent.origin.y))
        .transformed(by: CGAffineTransform(scaleX: CGFloat(w) / extent.width, y: CGFloat(h) / extent.height))
    var rgba = [UInt8](repeating: 0, count: w * h * 4)
    context.render(small, toBitmap: &rgba, rowBytes: w * 4, bounds: CGRect(x: 0, y: 0, width: w, height: h),
                   format: .RGBA8, colorSpace: CGColorSpaceCreateDeviceRGB())
    var gray = [UInt8](repeating: 0, count: w * h)
    for i in 0..<(w * h) {
        gray[i] = UInt8((Int(rgba[i * 4]) * 30 + Int(rgba[i * 4 + 1]) * 59 + Int(rgba[i * 4 + 2]) * 11) / 100)
    }
    return gray
}

/// How much of the picture changed: the share of the small copy's points that changed clearly.
func changedShare(_ a: [UInt8], _ b: [UInt8]) -> Double {
    guard a.count == b.count, !a.isEmpty else { return 0 }
    var changed = 0
    for i in 0..<a.count where abs(Int(a[i]) - Int(b[i])) > 28 { changed += 1 }
    return Double(changed) / Double(a.count)
}

/// How many people Vision sees in the picture (on this Mac, no network).
func countPeople(_ image: CIImage) -> Int {
    let request = VNDetectHumanRectanglesRequest()
    let handler = VNImageRequestHandler(ciImage: image, options: [:])
    do { try handler.perform([request]) } catch { return 0 }
    return (request.results ?? []).filter { $0.confidence >= 0.5 }.count
}

func cameraGuard(_ req: [String: Any]) throws -> Any {
    let dir = str(req, "dir")
    if dir.isEmpty { throw Failure(code: "bad-request", message: "no dir") }
    let maxSeconds = min(43200.0, max(30.0, (req["maxSeconds"] as? Double) ?? 3600))
    let personOnly = ((req["mode"] as? String) ?? "person") != "motion"
    let threshold = min(0.5, max(0.005, (req["threshold"] as? Double) ?? 0.03))
    let cooldown = max(10.0, (req["cooldown"] as? Double) ?? 60)
    let fm = FileManager.default
    let events = (dir as NSString).appendingPathComponent("events")
    try? fm.createDirectory(atPath: events, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let stopFile = (dir as NSString).appendingPathComponent("stop")
    let alive = (dir as NSString).appendingPathComponent("alive")
    let context = CIContext()
    let started = Date()
    let lastLook = Box(Date.distantPast)
    let lastEvent = Box(Date.distantPast)
    let previous = Box<[UInt8]?>(nil)
    let pending = Box<(people: Int, changed: Double)?>(nil)
    let count = Box(0)
    // Twice a second is enough to notice someone; the first seconds are skipped while the camera adjusts its light.
    let gate: () -> Bool = {
        if Date().timeIntervalSince(lastLook.value) < 0.5 { return false }
        lastLook.value = Date()
        return true
    }
    let inspect: (CIImage) -> Bool = { image in
        guard let gray = grayThumbnail(image, context: context) else { return false }
        let before = previous.value
        previous.value = gray
        guard let before = before, Date().timeIntervalSince(started) > 3,
              Date().timeIntervalSince(lastEvent.value) > cooldown else { return false }
        let changed = changedShare(before, gray)
        if changed < threshold { return false }
        let people = countPeople(image)
        if personOnly && people == 0 { return false }
        pending.value = (people, changed)
        return true
    }
    let grabber = FrameGrabber(quality: 0.75, maxWidth: 1280, gate: gate, inspect: inspect) { jpeg in
        guard let found = pending.value else { return true }
        pending.value = nil
        lastEvent.value = Date()
        let name = String(Int(Date().timeIntervalSince1970 * 1000))
        let picture = (events as NSString).appendingPathComponent("\(name).jpg")
        let info = (events as NSString).appendingPathComponent("\(name).json")
        let json = "{\"people\":\(found.people),\"changed\":\(String(format: "%.3f", found.changed))}"
        if fm.createFile(atPath: picture, contents: jpeg, attributes: [.posixPermissions: 0o600]) {
            // The note goes last: Brain takes an event only once its note exists.
            _ = fm.createFile(atPath: info, contents: Data(json.utf8), attributes: [.posixPermissions: 0o600])
            count.value += 1
        }
        return true
    }
    try grabber.start()
    while true {
        Thread.sleep(forTimeInterval: 0.5)
        if fm.fileExists(atPath: stopFile) { break }
        if Date().timeIntervalSince(started) > maxSeconds { break }
        let touched = (try? fm.attributesOfItem(atPath: alive)[.modificationDate] as? Date) ?? started
        if Date().timeIntervalSince(touched) > 15 { break }
    }
    grabber.stop()
    return ["events": count.value, "seconds": Int(Date().timeIntervalSince(started))]
}

// ------------------------------------------------------------------ WhatsApp (sending only)
// The official WhatsApp app on this Mac: it opens the chat with the text already written (whatsapp://send),
// and Brain Helper presses Return in it. Needs the Accessibility permission, an unlocked Mac, and WhatsApp
// signed in. Nothing is read from WhatsApp.

let whatsAppIds = ["net.whatsapp.WhatsApp", "desktop.WhatsApp"]

func accessibilityStatus() -> String { AXIsProcessTrusted() ? "full" : "denied" }

func screenLocked() -> Bool {
    guard let info = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
    if let locked = info["CGSSessionScreenIsLocked"] as? Bool { return locked }
    return ((info["CGSSessionScreenIsLocked"] as? Int) ?? 0) == 1
}

func whatsAppInstalled() -> Bool {
    whatsAppIds.contains { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) != nil }
}

func frontWhatsApp() -> NSRunningApplication? {
    guard let front = NSWorkspace.shared.frontmostApplication, let id = front.bundleIdentifier, whatsAppIds.contains(id) else { return nil }
    return front
}

func whatsAppSend(_ req: [String: Any]) throws -> Any {
    let phone = String(str(req, "phone").filter { $0.isASCII && $0.isNumber })
    let text = str(req, "text")
    if phone.count < 8 || phone.count > 15 || text.isEmpty { throw Failure(code: "bad-request", message: "phone/text") }
    guard let appURL = whatsAppIds.lazy.compactMap({ NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) }).first else {
        throw Failure(code: "whatsapp-missing", message: "WhatsApp is not installed")
    }
    if !AXIsProcessTrusted() { throw Failure(code: "accessibility-denied", message: "no accessibility permission") }
    if screenLocked() { throw Failure(code: "screen-locked", message: "the Mac is locked") }

    var parts = URLComponents()
    parts.scheme = "whatsapp"
    parts.host = "send"
    parts.queryItems = [URLQueryItem(name: "phone", value: phone), URLQueryItem(name: "text", value: text)]
    // A "+" in the text would arrive as a space.
    parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
    guard let url = parts.url else { throw Failure(code: "bad-request", message: "url") }

    let config = NSWorkspace.OpenConfiguration()
    config.activates = true
    let opened = DispatchSemaphore(value: 0)
    let openError = Box<Error?>(nil)
    NSWorkspace.shared.open([url], withApplicationAt: appURL, configuration: config) { _, error in
        openError.value = error
        opened.signal()
    }
    if opened.wait(timeout: .now() + 15) == .timedOut { throw Failure(code: "whatsapp-open", message: "WhatsApp did not open") }
    if let e = openError.value { throw Failure(code: "whatsapp-open", message: e.localizedDescription) }

    // WhatsApp in front, then a moment for the chat and its draft to load.
    var app: NSRunningApplication? = nil
    let deadline = Date().addingTimeInterval(12)
    while Date() < deadline {
        if let a = frontWhatsApp() { app = a; break }
        if let running = NSRunningApplication.runningApplications(withBundleIdentifier: whatsAppIds[0]).first
            ?? NSRunningApplication.runningApplications(withBundleIdentifier: whatsAppIds[1]).first {
            running.activate()
        }
        Thread.sleep(forTimeInterval: 0.3)
    }
    guard let wa = app else { throw Failure(code: "whatsapp-front", message: "WhatsApp did not come to the front") }
    Thread.sleep(forTimeInterval: 2.5)
    // Only if nothing else took the front meanwhile: Return must go to WhatsApp and nowhere else.
    guard frontWhatsApp()?.processIdentifier == wa.processIdentifier else {
        throw Failure(code: "whatsapp-front", message: "another app came to the front")
    }
    let source = CGEventSource(stateID: .hidSystemState)
    guard let down = CGEvent(keyboardEventSource: source, virtualKey: 36, keyDown: true),
          let up = CGEvent(keyboardEventSource: source, virtualKey: 36, keyDown: false) else {
        throw Failure(code: "error", message: "keyboard event")
    }
    down.postToPid(wa.processIdentifier)
    up.postToPid(wa.processIdentifier)
    Thread.sleep(forTimeInterval: 0.6)
    return ["sent": true, "phone": phone]
}

func status() -> Any {
    var out: [String: Any] = ["calendar": ekStatus(.event), "reminders": ekStatus(.reminder), "contacts": contactsStatus(), "camera": cameraStatus(),
                              "microphone": micStatus(), "accessibility": accessibilityStatus(),
                              "whatsapp": whatsAppInstalled() ? "installed" : "missing"]
    let store = EKEventStore()
    if ekStatus(.event) == "full" { out["calendars"] = calendars(store) }
    if ekStatus(.reminder) == "full" { out["lists"] = reminderLists(store) }
    return out
}

func authorize() -> Any {
    DispatchQueue.main.async { NSApp.activate(ignoringOtherApps: true) }
    let store = EKEventStore()
    if ekStatus(.event) == "notDetermined" { _ = requestEventKit(store, .event) }
    if ekStatus(.reminder) == "notDetermined" { _ = requestEventKit(store, .reminder) }
    if contactsStatus() == "notDetermined" { _ = requestContacts() }
    if cameraStatus() == "notDetermined" { _ = requestCamera() }
    if micStatus() == "notDetermined" { _ = requestMic() }
    // Accessibility can't be asked for in a window of our own: macOS shows its prompt and opens Settings.
    if !AXIsProcessTrusted() {
        _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
    }
    // Notes and Messages are controlled through AppleScript: macOS asks once for each.
    var notes = "full"
    var messages = "full"
    do { _ = try runAppleScript("tell application \"Notes\" to count notes") } catch let f as Failure {
        notes = f.code == "automation-denied" ? "denied" : "error: \(f.message)"
    } catch { notes = "error" }
    do { _ = try runAppleScript("tell application \"Messages\" to count accounts") } catch let f as Failure {
        messages = f.code == "automation-denied" ? "denied" : "error: \(f.message)"
    } catch { messages = "error" }
    return [
        "calendar": ekStatus(.event), "reminders": ekStatus(.reminder), "contacts": contactsStatus(),
        "notes": notes, "messages": messages, "camera": cameraStatus(), "microphone": micStatus(),
        "accessibility": accessibilityStatus(),
    ]
}

func handle(_ req: [String: Any]) throws -> Any {
    switch str(req, "op") {
    case "status": return status()
    case "events": return try events(req)
    case "calendars":
        try needAccess(.event)
        return ["calendars": calendars(EKEventStore())]
    case "createEvent": return try createEvent(req)
    case "reminders": return try reminders(req)
    case "createReminder": return try createReminder(req)
    case "completeReminder": return try completeReminder(req)
    case "contacts": return try contacts(req)
    case "applescript": return ["output": try runAppleScript(str(req, "source"))]
    case "cameraPhoto": return try cameraPhoto(req)
    case "cameraLive": return try cameraLive(req)
    case "cameraGuard": return try cameraGuard(req)
    case "whatsappSend": return try whatsAppSend(req)
    default: throw Failure(code: "bad-request", message: "unknown op")
    }
}

// ------------------------------------------------------------------ main

func argument(_ name: String) -> String? {
    let args = CommandLine.arguments
    guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
    return args[i + 1]
}

func writeResponse(_ object: Any) {
    guard let path = argument("--response") else { return }
    let data = (try? JSONSerialization.data(withJSONObject: object, options: [])) ?? Data("{\"ok\":false,\"code\":\"encode\"}".utf8)
    FileManager.default.createFile(atPath: path, contents: data, attributes: [.posixPermissions: 0o600])
}

func work() -> Int32 {
    if CommandLine.arguments.contains("--authorize") {
        writeResponse(["ok": true, "result": authorize()])
        return 0
    }
    guard let path = argument("--request"),
          let data = FileManager.default.contents(atPath: path),
          let req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    else {
        writeResponse(["ok": false, "code": "bad-request", "message": "no request"])
        return 1
    }
    do {
        writeResponse(["ok": true, "result": try handle(req)])
    } catch let f as Failure {
        writeResponse(["ok": false, "code": f.code, "message": f.message])
    } catch {
        writeResponse(["ok": false, "code": "error", "message": "\(error)"])
    }
    return 0
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
DispatchQueue.global(qos: .userInitiated).async {
    let code = work()
    exit(code)
}
app.run()
