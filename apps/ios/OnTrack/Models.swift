import Foundation

enum AppPreferenceKey {
    static let appearance = "ontrack_appearance"
    static let darkMode = "ontrack_dark_mode"
    static let language = "ontrack_language"
    static let messageFormat = "ontrack_message_format"
    static let electronicTicketOnly = "ontrack_electronic_ticket_only"
    static let messageTemplate = "ontrack_message_template"
}

enum AppLanguageSetting: String, CaseIterable, Identifiable {
    case system
    case zhTW
    case en

    var id: String { rawValue }

    static var current: AppLanguageSetting {
        guard let rawValue = UserDefaults.standard.string(forKey: AppPreferenceKey.language),
              let setting = AppLanguageSetting(rawValue: rawValue) else {
            return .system
        }

        return setting
    }

    var isZh: Bool {
        switch self {
        case .system:
            Locale.current.language.languageCode?.identifier == "zh"
        case .zhTW:
            true
        case .en:
            false
        }
    }
}

enum AppAppearanceSetting: String, CaseIterable, Identifiable {
    case system
    case light
    case dark
    case sage
    case amethyst
    case ember

    var id: String { rawValue }

    var requiresSupporter: Bool {
        switch self {
        case .system, .light, .dark:
            false
        case .sage, .amethyst, .ember:
            true
        }
    }

    static var current: AppAppearanceSetting {
        if let rawValue = UserDefaults.standard.string(forKey: AppPreferenceKey.appearance),
           let setting = AppAppearanceSetting(rawValue: rawValue) {
            return setting
        }

        if UserDefaults.standard.object(forKey: AppPreferenceKey.darkMode) != nil {
            return UserDefaults.standard.bool(forKey: AppPreferenceKey.darkMode) ? .dark : .light
        }

        return .light
    }
}

private enum AppLanguage {
    static var isZh: Bool {
        AppLanguageSetting.current.isZh
    }
}

struct Station: Decodable, Identifiable, Hashable {
    let id: String
    let name: String
    let nameEn: String
    let lat: Double?
    let lon: Double?

    var displayName: String {
        AppLanguage.isZh ? name : nameEn.replacingOccurrences(of: "_", with: " ")
    }
}

struct TrainInfo: Decodable, Identifiable {
    let trainNo: String
    let trainType: String
    let direction: Int
    let originStation: String
    let destinationStation: String
    let departureTime: String
    let arrivalTime: String
    let tripLine: Int?
    var price: Int?
    var delay: Int?
    var status: TrainStatus
    var suspension: String? = nil
    var suspendedStations: [String]? = nil

    var terminusId: String? = nil
    var transfer: TrainTransfer? = nil
    var splitFare = false

    private enum CodingKeys: String, CodingKey {
        case trainNo, trainType, direction, originStation, destinationStation, departureTime, arrivalTime
        case tripLine, price, delay, status, suspension, suspendedStations, terminusId
    }

    var isCancelled: Bool {
        status == .cancelled || ["full", "origin-stop", "destination-stop"].contains(suspension ?? "")
    }

    var canBoard: Bool {
        !isCancelled &&
            Self.clockMinutes(departureTime) != nil && Self.clockMinutes(arrivalTime) != nil
    }

    fileprivate static func clockMinutes(_ value: String) -> Int? {
        guard value.utf8.count == 5 else { return nil }
        let bytes = Array(value.utf8)
        guard bytes[2] == 58, [0, 1, 3, 4].allSatisfy({ (48...57).contains(bytes[$0]) }) else { return nil }
        let hours = Int(bytes[0] - 48) * 10 + Int(bytes[1] - 48)
        let minutes = Int(bytes[3] - 48) * 10 + Int(bytes[4] - 48)
        guard hours < 24, minutes < 60 else { return nil }
        return hours * 60 + minutes
    }

    var id: String { trainNo }

    var supportsElectronicTicket: Bool {
        let unsupportedMarkers = [
            "觀光", "團體", "太魯閣", "普悠瑪", "新自強",
            "3000", "專開", "商務", "親子", "郵輪",
        ]
        return !unsupportedMarkers.contains { trainType.contains($0) }
    }
}

extension TrainInfo {
    init(from decoder: Decoder) throws {
        let row = try decoder.container(keyedBy: CodingKeys.self)
        trainNo = try row.decode(String.self, forKey: .trainNo)
        trainType = try row.decode(String.self, forKey: .trainType)
        direction = try row.decode(Int.self, forKey: .direction)
        originStation = (try? row.decode(String.self, forKey: .originStation)) ?? ""
        destinationStation = (try? row.decode(String.self, forKey: .destinationStation)) ?? ""
        departureTime = (try? row.decode(String.self, forKey: .departureTime)) ?? "--:--"
        arrivalTime = (try? row.decode(String.self, forKey: .arrivalTime)) ?? "--:--"
        tripLine = try? row.decode(Int.self, forKey: .tripLine)
        price = (try? row.decode(Int.self, forKey: .price)).flatMap { $0 >= 0 ? $0 : nil }
        delay = (try? row.decode(Int.self, forKey: .delay)).flatMap { (0..<1440).contains($0) ? $0 : nil }
        status = (try? row.decode(TrainStatus.self, forKey: .status)) ?? .unknown
        suspension = try? row.decode(String.self, forKey: .suspension)
        suspendedStations = try? row.decode([String].self, forKey: .suspendedStations)
        terminusId = try? row.decode(String.self, forKey: .terminusId)
    }
}

enum TrainStatus: String, Decodable {
    case onTime = "on-time"
    case delayed
    case cancelled
    case unknown
}

struct ScheduleResponse: Decodable {
    let date: String
    let origin: Station
    let destination: Station
    var trains: [TrainInfo]
    let meta: ScheduleMeta?
    var connections: TrainConnections? = nil
    var journeyFares: JourneyFares? = nil
}

// Decode optional planning data independently so an invalid transfer never hides direct services.
extension ScheduleResponse {
    init(from decoder: Decoder) throws {
        let data = try decoder.container(keyedBy: CodingKeys.self)
        date = try data.decode(String.self, forKey: .date)
        origin = try data.decode(Station.self, forKey: .origin)
        destination = try data.decode(Station.self, forKey: .destination)
        let rows = try data.decode([ScheduleRow<TrainInfo>].self, forKey: .trains)
        var services: [TrainInfo] = []
        var indices: [String: Int] = [:]
        for row in rows {
            guard let train = row.value, train.canBoard || train.isCancelled,
                  !train.trainNo.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  !train.trainType.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
            if let index = indices[train.id] {
                if train.isCancelled { services[index] = train }
            } else {
                indices[train.id] = services.count
                services.append(train)
            }
        }
        trains = services
        meta = try? data.decode(ScheduleMeta.self, forKey: .meta)
        if data.contains(.connections), try !data.decodeNil(forKey: .connections) {
            connections = (try? data.decode(TrainConnections.self, forKey: .connections))
                ?? TrainConnections(first: [], second: [], failed: true)
        }
        journeyFares = try? data.decode(JourneyFares.self, forKey: .journeyFares)
    }

    private enum CodingKeys: String, CodingKey {
        case date, origin, destination, trains, meta, connections, journeyFares
    }
}

private struct ScheduleRow<Value: Decodable>: Decodable {
    let value: Value?
    init(from decoder: Decoder) {
        value = try? Value(from: decoder)
    }
}

struct JourneyFares: Decodable {
    var km: Double? = nil
    var local: Int? = nil
    var express: Int? = nil
}

extension JourneyFares {
    private enum CodingKeys: String, CodingKey { case km, local, express }

    init(from decoder: Decoder) throws {
        let data = try decoder.container(keyedBy: CodingKeys.self)
        km = (try? data.decode(Double.self, forKey: .km)).flatMap { $0 > 0 ? $0 : nil }
        local = (try? data.decode(Int.self, forKey: .local)).flatMap { $0 > 0 ? $0 : nil }
        express = (try? data.decode(Int.self, forKey: .express)).flatMap { $0 > 0 ? $0 : nil }
    }
}

struct TrainConnections: Decodable {
    var first: [ConnectionTrain]
    var second: [ConnectionTrain]
    var failed = false
    var limited = false
}

extension TrainConnections {
    private enum CodingKeys: String, CodingKey { case first, second, failed }
    init(from decoder: Decoder) throws {
        let data = try decoder.container(keyedBy: CodingKeys.self)
        failed = (try? data.decode(Bool.self, forKey: .failed)) ?? false
        first = try data.decode([ScheduleRow<ConnectionTrain>].self, forKey: .first).compactMap(\.value)
        second = try data.decode([ScheduleRow<ConnectionTrain>].self, forKey: .second).compactMap(\.value)
    }
}

struct ConnectionTrain: Decodable {
    let trainNo: String
    let trainType: String
    let direction: Int
    let anchor: String
    let calls: [ConnectionCall]
    var delay: Int? = nil
    var terminusId: String? = nil
    var stopIds: [String]? = nil
    var predictionDeadline: Date? = nil
    var status: TrainStatus? = nil
    var suspension: String? = nil
}

extension ConnectionTrain {
    private enum CodingKeys: String, CodingKey {
        case trainNo, trainType, direction, anchor, calls, delay, terminusId, stopIds, status, suspension
    }

    init(from decoder: Decoder) throws {
        let row = try decoder.container(keyedBy: CodingKeys.self)
        trainNo = try row.decode(String.self, forKey: .trainNo)
        trainType = try row.decode(String.self, forKey: .trainType)
        direction = try row.decode(Int.self, forKey: .direction)
        anchor = try row.decode(String.self, forKey: .anchor)
        calls = try row.decode([ScheduleRow<ConnectionCall>].self, forKey: .calls).compactMap(\.value)
        delay = (try? row.decode(Int.self, forKey: .delay)).flatMap { $0 >= 0 ? $0 : nil }
        terminusId = try? row.decode(String.self, forKey: .terminusId)
        stopIds = try? row.decode([String].self, forKey: .stopIds)
        status = try? row.decode(TrainStatus.self, forKey: .status)
        suspension = try? row.decode(String.self, forKey: .suspension)
    }
}

struct ConnectionCall: Decodable {
    let id: String
    let time: String
    let price: Int?
    let km: Double?

    init(_ id: String, _ time: String, _ price: Int? = nil, _ km: Double? = nil) {
        self.id = id
        self.time = time
        self.price = price
        self.km = km
    }

    // Worker tuples are [station ID, time] with optional price and distance in fixtures.
    init(from decoder: Decoder) throws {
        var row = try decoder.unkeyedContainer()
        id = try row.decode(String.self)
        time = try row.decode(String.self)
        price = (try? row.decodeIfPresent(Int.self)).flatMap { $0 > 0 ? $0 : nil }
        km = (try? row.decodeIfPresent(Double.self)).flatMap { $0 > 0 ? $0 : nil }
    }
}

final class TrainTransfer: Sendable {
    let first, second: TrainInfo
    let viaId, via, reach, leave: String
    let wait: Int
    let firstStops, secondStops: [String]?

    init(first: TrainInfo, second: TrainInfo, viaId: String, via: String, reach: String, leave: String,
         wait: Int, firstStops: [String]?, secondStops: [String]?) {
        self.first = first
        self.second = second
        self.viaId = viaId
        self.via = via
        self.reach = reach
        self.leave = leave
        self.wait = wait
        self.firstStops = firstStops
        self.secondStops = secondStops
    }
}

struct ScheduleMeta: Decodable {
    let scheduleCacheStatus: ScheduleCacheStatus
    let scheduleSnapshotFetchedAt: String?
    let liveDataStatus: LiveDataStatus
    let liveDataFetchedAt: String?
    let liveDataAgeSeconds: Int?
}

extension ScheduleMeta {
    func predictionDeadline(received: Date) -> Date {
        guard liveDataStatus == .fresh else { return .distantPast }
        let calendar = Formatters.taipeiCalendar
        func lifetime(_ date: Date) -> TimeInterval {
            let hour = calendar.component(.hour, from: date)
            if calendar.isDateInWeekend(date) { return (9..<20).contains(hour) ? 1800 : 3600 }
            if (6..<9).contains(hour) || (16..<20).contains(hour) { return 600 }
            return (9..<23).contains(hour) ? 1800 : 3600
        }
        var observed = received.addingTimeInterval(-Double(max(0, liveDataAgeSeconds ?? 0)))
        if let stamp = liveDataFetchedAt {
            let parser = ISO8601DateFormatter()
            parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let date = parser.date(from: stamp) ?? ISO8601DateFormatter().date(from: stamp) {
                observed = min(observed, date)
            }
        }
        let next = calendar.dateInterval(of: .hour, for: received)?.end ?? received
        return min(observed.addingTimeInterval(lifetime(received)),
                   max(next, observed.addingTimeInterval(lifetime(next))))
    }
}

extension ScheduleResponse {
    func nextPredictionExpiry(received: Date, after now: Date) -> Date? {
        var deadlines = [meta?.predictionDeadline(received: received)].compactMap { $0 }
        if let links = connections, links.limited {
            deadlines += (links.first + links.second).compactMap(\.predictionDeadline)
        }
        return deadlines.filter { $0 > now }.min()
    }

    func projected(received: Date, at now: Date) -> ScheduleResponse {
        var result = self
        let deadline = meta?.predictionDeadline(received: received) ?? .distantPast
        if now >= deadline {
            for index in result.trains.indices {
                result.trains[index].delay = nil
                if !result.trains[index].isCancelled { result.trains[index].status = .unknown }
            }
        }
        func projectedLeg(_ train: ConnectionTrain) -> ConnectionTrain {
            guard now >= (train.predictionDeadline ?? deadline) else { return train }
            var scheduled = train
            scheduled.delay = nil
            if scheduled.status != .cancelled { scheduled.status = .unknown }
            return scheduled
        }
        if var links = connections {
            links.first = links.first.map(projectedLeg)
            links.second = links.second.map(projectedLeg)
            result.connections = links
        }
        return result
    }
}

enum ScheduleCacheStatus: String, Decodable {
    case hit
    case derived
    case warming
}

enum LiveDataStatus: String, Decodable {
    case fresh
    case stale
    case unavailable
    case notApplicable = "not-applicable"
}

enum TimeMode: String, CaseIterable, Identifiable {
    case now
    case departure
    case arrival
    case lastTrain

    var id: String { rawValue }

    var title: String {
        switch self {
        case .now:
            AppText.now
        case .departure:
            AppText.departure
        case .arrival:
            AppText.arrival
        case .lastTrain:
            AppText.lastTrain
        }
    }

    var scheduleMode: TimeMode {
        switch self {
        case .now, .lastTrain:
            .departure
        case .departure, .arrival:
            self
        }
    }
}

struct TimeSelection: Equatable {
    var mode: TimeMode
    var date: Date

    static let futureDayLimit = 7
    static let lastTrainHour = 23
    static let lastTrainMinute = 59

    static func current(mode: TimeMode = .now, date: Date = Date()) -> TimeSelection {
        TimeSelection(
            mode: mode,
            date: date
        )
    }

    func rolledForward(at now: Date) -> TimeSelection {
        let calendar = Formatters.taipeiCalendar
        guard date < calendar.startOfDay(for: now) else { return self }
        if mode == .now { return .current(date: now) }
        let time = calendar.dateComponents([.hour, .minute], from: date)
        let today = calendar.date(bySettingHour: time.hour ?? 0, minute: time.minute ?? 0, second: 0, of: now)
        return TimeSelection(mode: mode, date: today ?? now)
    }

    var scheduleDate: Date {
        date
    }

    var scheduleTime: String {
        if mode == .lastTrain {
            return String(format: "%02d:%02d", Self.lastTrainHour, Self.lastTrainMinute)
        }

        return Formatters.displayTime.string(from: date)
    }
}

struct DisplaySchedule {
    let trains: [TrainInfo]
    let recommendedTrain: TrainInfo?
}

enum TrainDisplay {
    enum TrainTypeEmphasis {
        case neutral
        case mixed
        case primary
    }

    private static let trainTypeEN: [String: String] = [
        "自強": "TC",
        "莒光": "CK",
        "區間": "Local",
        "區間快": "F.Local",
        "太魯閣": "Taroko",
        "普悠瑪": "Puyuma",
        "新自強": "N.TC",
    ]

    static func trainType(_ trainType: String) -> String {
        let base = trainTypeBase(trainType)

        if AppLanguage.isZh {
            return base
        }

        return trainTypeEN[base] ?? base
    }

    static func trainTypeEmphasis(_ trainType: String) -> TrainTypeEmphasis {
        switch trainTypeBase(trainType) {
        case "自強", "太魯閣", "普悠瑪", "新自強":
            .primary
        case "區間快":
            .mixed
        default:
            .neutral
        }
    }

    private static func trainTypeBase(_ trainType: String) -> String {
        trainType
            .split(separator: "(", maxSplits: 1)
            .first
            .map(String.init)?
            .replacingOccurrences(of: "號", with: "") ?? trainType
    }

    static func trainIdentifier(trainType: String, number: String) -> String {
        let separator = AppLanguage.isZh ? "" : " "
        return "\(Self.trainType(trainType))\(separator)\(number)"
    }

    static func tripLine(_ tripLine: Int?) -> String? {
        switch tripLine {
        case 1:
            AppText.mountainLine
        case 2:
            AppText.coastLine
        default:
            nil
        }
    }

    static func price(_ price: Int?) -> String? {
        guard let price else { return nil }
        return "NT$\(price.formatted())"
    }

    static func adjustedTime(_ time: String, delay: Int?) -> String {
        addMinutes(delay ?? 0, to: time)
    }

    static func tripDuration(departure: String, arrival: String) -> String {
        guard departure != "--:--", arrival != "--:--" else { return "—" }
        let minutes = tripMinutes(departure: departure, arrival: arrival)
        let hours = minutes / 60
        let remainingMinutes = minutes % 60

        if hours == 0 {
            return "\(remainingMinutes)m"
        }

        return remainingMinutes == 0 ? "\(hours)h" : "\(hours)h\(remainingMinutes)m"
    }

    static func displaySchedule(trains: [TrainInfo], targetTime: String, timeMode: TimeMode) -> DisplaySchedule {
        let targetMinutes = timeToMinutes(targetTime)
        let comparisonMinutes: (TrainInfo) -> Int = { train in
            switch timeMode {
            case .now, .departure, .lastTrain:
                timeToMinutes(train.departureTime) + (train.canBoard ? (train.delay ?? 0) : 0)
            case .arrival:
                timeToMinutes(train.arrivalTime)
            }
        }
        let orderedTrains = trains.filter { $0.canBoard || $0.isCancelled }.enumerated()
            .sorted { lhs, rhs in
                let lhsMinutes = comparisonMinutes(lhs.element)
                let rhsMinutes = comparisonMinutes(rhs.element)
                return lhsMinutes == rhsMinutes ? lhs.offset < rhs.offset : lhsMinutes < rhsMinutes
            }
            .map(\.element)

        func result(_ window: [TrainInfo], candidates: [TrainInfo], preferLast: Bool = false) -> DisplaySchedule {
            let eligible = window.filter(\.canBoard)
            let fallback = candidates.filter(\.canBoard)
            let recommended = preferLast ? (eligible.last ?? fallback.last) : (eligible.first ?? fallback.first)
            var visible = window
            if let recommended, !window.contains(where: { $0.id == recommended.id }) {
                visible = (window + [recommended]).sorted { comparisonMinutes($0) < comparisonMinutes($1) }
            }
            return DisplaySchedule(trains: visible, recommendedTrain: recommended)
        }

        if timeMode == .arrival {
            let latestArrivalIndex = orderedTrains.lastIndex {
                comparisonMinutes($0) <= targetMinutes
            }
            guard let latestArrivalIndex else {
                let displayTrains = Array(orderedTrains.prefix(3))
                return result(displayTrains, candidates: orderedTrains)
            }
            let start = max(orderedTrains.startIndex, latestArrivalIndex - 2)
            let displayTrains = Array(orderedTrains[start...latestArrivalIndex])

            return result(displayTrains, candidates: Array(orderedTrains[...latestArrivalIndex]), preferLast: true)
        }
        let nextCatchableIndex = orderedTrains.firstIndex {
            let minutes = comparisonMinutes($0)
            return minutes >= targetMinutes || (timeMode != .lastTrain && $0.isCancelled && minutes >= targetMinutes - 15)
        }

        guard let nextCatchableIndex else {
            let displayTrains = Array(orderedTrains.suffix(3))
            return result(displayTrains, candidates: orderedTrains, preferLast: true)
        }

        let end = min(orderedTrains.count, nextCatchableIndex + 3)
        let displayTrains = Array(orderedTrains[nextCatchableIndex..<end])

        return result(displayTrains, candidates: Array(orderedTrains[nextCatchableIndex...]))
    }

    static func tripMinutes(departure: String, arrival: String) -> Int {
        var diff = timeToMinutes(arrival) - timeToMinutes(departure)
        if diff < 0 {
            diff += 24 * 60
        }
        return diff
    }

    private static func addMinutes(_ minutes: Int, to time: String) -> String {
        let total = timeToMinutes(time) + minutes
        let hours = (total / 60) % 24
        let displayMinutes = total % 60
        return "\(String(format: "%02d", hours)):\(String(format: "%02d", displayMinutes))"
    }

    private static func timeToMinutes(_ time: String) -> Int {
        TrainInfo.clockMinutes(time) ?? 24 * 60
    }

}

enum ShareMessageTemplate {
    private struct TokenMatch {
        let range: NSRange
    }

    struct Preset: Identifiable {
        let id: String
        let title: String
        let template: String
    }

    struct Field: Identifiable {
        let id: String
        let title: String

        var token: String { "{{\(id)}}" }
    }

    static var defaultTemplate: String {
        AppLanguageSetting.current.isZh
            ? "{{arrivalTime}}到{{destination}}"
            : "Arrive at {{destination}} at {{arrivalTime}}"
    }

    static var presets: [Preset] {
        if AppLanguageSetting.current.isZh {
            return [
                Preset(
                    id: "arrival",
                    title: AppText.arrivalOnlyMessageFormat,
                    template: "{{arrivalTime}}到{{destination}}"
                ),
                Preset(
                    id: "route",
                    title: AppText.routeArrivalMessageFormat,
                    template: "{{origin}}→{{destination}} {{arrivalTime}}到"
                ),
                Preset(
                    id: "ride",
                    title: AppText.rideMessageFormat,
                    template: "我搭{{trainType}}{{trainNumber}} {{arrivalTime}}到{{destination}}"
                ),
            ]
        }

        return [
            Preset(
                id: "arrival",
                title: AppText.arrivalOnlyMessageFormat,
                template: "Arrive at {{destination}} at {{arrivalTime}}"
            ),
            Preset(
                id: "route",
                title: AppText.routeArrivalMessageFormat,
                template: "{{origin}} → {{destination}}, arriving {{arrivalTime}}"
            ),
            Preset(
                id: "ride",
                title: AppText.rideMessageFormat,
                template: "I'm taking {{trainType}} {{trainNumber}}, arriving {{arrivalTime}} at {{destination}}"
            ),
        ]
    }

    static var fields: [Field] {
        [
            Field(id: "arrivalTime", title: AppText.messageFieldTime),
            Field(id: "departureTime", title: AppText.departureTime),
            Field(id: "trainType", title: AppText.messageFieldTrainType),
            Field(id: "trainNumber", title: AppText.messageFieldTrainNumber),
            Field(id: "origin", title: AppText.origin),
            Field(id: "destination", title: AppText.destination),
            Field(id: "duration", title: AppText.messageFieldDuration),
            Field(id: "fare", title: AppText.messageFieldFare),
            Field(id: "delay", title: AppText.messageFieldDelay),
            Field(id: "line", title: AppText.messageFieldLine),
        ]
    }

    static var sampleValues: [String: String] {
        [
            "arrivalTime": "09:41",
            "departureTime": "08:35",
            "trainType": AppLanguageSetting.current.isZh ? "區間" : "Local",
            "trainNumber": "1120",
            "origin": AppText.exampleOriginStation,
            "destination": AppText.exampleDestinationStation,
            "duration": "1h6m",
            "fare": "NT$177",
            "delay": AppLanguageSetting.current.isZh ? "準點" : "On time",
            "line": AppText.mountainLine,
        ]
    }

    static func resolved(_ template: String, legacyFormatRaw: String) -> String {
        guard template.isEmpty else {
            return template
        }

        if legacyFormatRaw == "routeArrival" {
            return presets.first { $0.id == "route" }?.template ?? defaultTemplate
        }

        return defaultTemplate
    }

    static func render(_ template: String, values: [String: String]) -> String {
        var message = template
        for field in fields {
            message = message.replacingOccurrences(
                of: field.token,
                with: values[field.id] ?? ""
            )
        }
        return message.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func displayLength(_ template: String) -> Int {
        let rawLength = (template as NSString).length
        return tokenMatches(in: template).reduce(rawLength) {
            $0 - $1.range.length + 1
        }
    }

    static func templateRange(
        forDisplayRange displayRange: NSRange,
        in template: String
    ) -> NSRange {
        let matches = tokenMatches(in: template)
        let displayLength = displayLength(template)
        let start = min(displayRange.location, displayLength)
        let end = min(displayRange.location + displayRange.length, displayLength)
        let rawStart = templateOffset(
            forDisplayOffset: start,
            template: template,
            matches: matches
        )
        let rawEnd = templateOffset(
            forDisplayOffset: end,
            template: template,
            matches: matches
        )

        return NSRange(location: rawStart, length: rawEnd - rawStart)
    }

    static func values(
        train: TrainInfo,
        origin: Station?,
        destination: Station
    ) -> [String: String] {
        // Journey times already include delays. Service fields describe the arriving train.
        let service = train.transfer?.second ?? train
        let delay = service.delay ?? 0
        return [
            "arrivalTime": TrainDisplay.adjustedTime(train.arrivalTime, delay: train.delay),
            "departureTime": TrainDisplay.adjustedTime(train.departureTime, delay: train.delay),
            "trainType": TrainDisplay.trainType(service.trainType),
            "trainNumber": service.trainNo,
            "origin": origin?.displayName ?? AppText.origin,
            "destination": destination.displayName,
            "duration": TrainDisplay.tripDuration(
                departure: train.departureTime,
                arrival: train.arrivalTime
            ),
            "fare": TrainDisplay.price(train.price) ?? "",
            "delay": delay > 0
                ? (AppLanguageSetting.current.isZh ? "誤點 \(delay) 分鐘" : "Delayed \(delay) minutes")
                : service.status == .unknown
                    ? (AppLanguageSetting.current.isZh ? "即時狀態未知" : "Live status unknown")
                    : (AppLanguageSetting.current.isZh ? "準點" : "On time"),
            "line": TrainDisplay.tripLine(service.tripLine) ?? "",
        ]
    }

    static func message(
        template: String,
        legacyFormatRaw: String,
        train: TrainInfo,
        origin: Station?,
        destination: Station
    ) -> String {
        render(
            resolved(template, legacyFormatRaw: legacyFormatRaw),
            values: values(train: train, origin: origin, destination: destination)
        )
    }

    private static func tokenMatches(in template: String) -> [TokenMatch] {
        let source = template as NSString
        let expression = try? NSRegularExpression(
            pattern: #"\{\{(\w+)\}\}"#
        )

        return expression?
            .matches(
                in: template,
                range: NSRange(location: 0, length: source.length)
            )
            .compactMap { match in
                guard
                    match.numberOfRanges > 1,
                    fields.contains(where: {
                        $0.id == source.substring(with: match.range(at: 1))
                    })
                else {
                    return nil
                }

                return TokenMatch(range: match.range)
            } ?? []
    }

    private static func templateOffset(
        forDisplayOffset targetOffset: Int,
        template: String,
        matches: [TokenMatch]
    ) -> Int {
        let sourceLength = (template as NSString).length
        var rawCursor = 0
        var displayCursor = 0

        for match in matches {
            let plainTextLength = match.range.location - rawCursor
            if targetOffset <= displayCursor + plainTextLength {
                return rawCursor + targetOffset - displayCursor
            }

            rawCursor += plainTextLength
            displayCursor += plainTextLength

            if targetOffset <= displayCursor + 1 {
                return targetOffset == displayCursor
                    ? match.range.location
                    : NSMaxRange(match.range)
            }

            rawCursor = NSMaxRange(match.range)
            displayCursor += 1
        }

        return min(
            rawCursor + targetOffset - displayCursor,
            sourceLength
        )
    }
}

enum Formatters {
    static let taipeiTimeZone = TimeZone(identifier: "Asia/Taipei")!
    static var taipeiCalendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = taipeiTimeZone
        return calendar
    }

    static let scheduleDate: DateFormatter = {
        let formatter = DateFormatter()
        formatter.calendar = taipeiCalendar
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = taipeiTimeZone
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }()

    static let displayTime: DateFormatter = {
        let formatter = DateFormatter()
        formatter.calendar = taipeiCalendar
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = taipeiTimeZone
        formatter.dateFormat = "HH:mm"
        return formatter
    }()
}

enum AppText {
    private static var isZh: Bool {
        AppLanguage.isZh
    }

    static var now: String { isZh ? "現在" : "Now" }
    static var leaveNow: String { isZh ? "立即出發" : "Leave now" }
    static var departure: String { isZh ? "出發" : "Depart" }
    static var arrival: String { isZh ? "抵達" : "Arrive" }
    static var lastTrain: String { isZh ? "末班" : "Last" }
    static var queryTodayLastTrain: String { isZh ? "查詢今日末班車" : "Find today's last train" }
    static var chooseRoute: String { isZh ? "選擇路線" : "Choose a route" }
    static var cancelled: String { isZh ? "停駛" : "Cancelled" }
    static var noTrainsAvailable: String { isZh ? "查無可搭乘班次" : "No trains available" }
    static var origin: String { isZh ? "出發站" : "Origin" }
    static var destination: String { isZh ? "抵達站" : "Destination" }
    static var selectOrigin: String { isZh ? "選擇出發站" : "Select origin" }
    static var selectDestination: String { isZh ? "選擇抵達站" : "Select destination" }
    static var searchStation: String { isZh ? "搜尋車站" : "Search stations" }
    static var cancel: String { isZh ? "取消" : "Cancel" }
    static var clear: String { isZh ? "清除" : "Clear" }
    static var copyMessage: String { isZh ? "複製訊息" : "Copy message" }
    static var copied: String { isZh ? "已複製" : "Copied" }
    static var done: String { isZh ? "完成" : "Done" }
    static var loading: String { isZh ? "載入中" : "Loading" }
    static var notSelected: String { isZh ? "尚未選擇" : "Not selected" }
    static var selected: String { isZh ? "已選取" : "Selected" }
    static var shareInfo: String { isZh ? "分享資訊" : "Share info" }
    static var selectTrain: String { isZh ? "選擇列車" : "Select train" }
    static func delayedMinutes(_ minutes: Int) -> String {
        isZh ? "延誤\(minutes)分" : "Delayed \(minutes) min"
    }
    static var expandTrainPanel: String { isZh ? "展開班次面板" : "Expand train panel" }
    static var collapseTrainPanel: String { isZh ? "收合班次面板" : "Collapse train panel" }
    static var refreshLiveStatus: String { isZh ? "更新即時狀態" : "Refresh live status" }
    static var enableLocationAccess: String { isZh ? "開啟定位權限" : "Enable location access" }
    static var useCurrentLocation: String { isZh ? "使用目前位置" : "Use current location" }
    static var refreshLocatedOrigin: String { isZh ? "重新定位出發站" : "Refresh located origin" }
    static var mountainLine: String { isZh ? "山線" : "Mountain Line" }
    static var coastLine: String { isZh ? "海線" : "Coast Line" }
    static var shareText: String { isZh ? "分享到站資訊" : "Share arrival info" }
    static var shareVia: String { isZh ? "分享" : "Share" }
    static var swapStations: String { isZh ? "交換出發站和抵達站" : "Swap origin and destination" }
    static var today: String { isZh ? "今天" : "Today" }
    static var tomorrow: String { isZh ? "明天" : "Tomorrow" }
    static var date: String { isZh ? "日期" : "Date" }
    static var time: String { isZh ? "時間" : "Time" }
    static var timeMode: String { isZh ? "時間類型" : "Time mode" }
    static var settings: String { isZh ? "設定" : "Settings" }
    static var settingsUpdateAvailable: String {
        isZh ? "設定，有可用更新" : "Settings, update available"
    }
    static var updateAvailable: String { isZh ? "新版本！" : "Update available" }
    static func updateToVersion(_ version: String) -> String {
        isZh ? "更新至 \(version)" : "Update to \(version)"
    }
    static var ignoreThisVersion: String { isZh ? "忽略此版本" : "Ignore this version" }
    static var updatePreviewReleaseNotes: String {
        isZh
            ? "讓即時列車資訊更新更快，並提升小工具的穩定性。"
            : "Faster live-train updates and a more reliable widget."
    }
    static var language: String { isZh ? "語言" : "Language" }
    static var systemLanguage: String { isZh ? "系統" : "System" }
    static var traditionalChinese: String { "繁體中文" }
    static var english: String { "English" }
    static var theme: String { isZh ? "主題" : "Theme" }
    static var appIcon: String { isZh ? "App 圖示" : "App Icon" }
    static var defaultIcon: String { isZh ? "預設" : "Default" }
    static var systemAppearance: String { isZh ? "系統" : "System" }
    static var lightAppearance: String { isZh ? "亮色" : "Light" }
    static var darkAppearance: String { isZh ? "暗色" : "Dark" }
    static var sageTheme: String { isZh ? "鼠尾草" : "Sage" }
    static var amethystTheme: String { isZh ? "紫水晶" : "Amethyst" }
    static var emberTheme: String { isZh ? "餘燼" : "Ember" }
    static var preferences: String { isZh ? "偏好設定" : "Preferences" }
    static var electronicTicketOnly: String { isZh ? "使用電子票證" : "Use a fare card" }
    static var cardFareNote: String {
        isZh ? "開啟後僅顯示可刷卡的車種，並估算刷卡票價。" : "Show only eligible trains and estimate fares at card rates."
    }
    static var arrivalOnlyMessageFormat: String { isZh ? "抵達時間" : "Arrival only" }
    static var routeArrivalMessageFormat: String { isZh ? "路線與抵達" : "Route and arrival" }
    static var rideMessageFormat: String { isZh ? "我的搭乘" : "My ride" }
    static var customizeShareMessage: String { isZh ? "自訂分享訊息" : "Customize share message" }
    static var shareMessageEditor: String { isZh ? "分享訊息" : "Share Message" }
    static var shareMessageEditorIntro: String {
        isZh
            ? "輸入自己的文字，再點選下方欄位，以標籤加入會隨列車更新的資訊。"
            : "Write anything, then add the fields below as inline pills that update with the selected train."
    }
    static var preview: String { isZh ? "預覽" : "Preview" }
    static var message: String { isZh ? "訊息" : "Message" }
    static var messageEmptyPreview: String {
        isZh ? "加入文字或列車資訊來建立訊息" : "Add text or train details to build your message"
    }
    static var presets: String { isZh ? "預設格式" : "Presets" }
    static var back: String { isZh ? "返回" : "Back" }
    static var messageFieldTime: String { isZh ? "抵達時間" : "Arrival Time" }
    static var departureTime: String { isZh ? "出發時間" : "Departure Time" }
    static var messageFieldTrainType: String { isZh ? "列車類型" : "Train Type" }
    static var messageFieldTrainNumber: String { isZh ? "車次" : "Train Number" }
    static var messageFieldDuration: String { isZh ? "車程" : "Duration" }
    static var messageFieldFare: String { isZh ? "票價" : "Fare" }
    static var messageFieldDelay: String { isZh ? "誤點狀態" : "Delay" }
    static var messageFieldLine: String { isZh ? "路線" : "Line" }
    static var exampleOriginStation: String { isZh ? "新竹" : "Hsinchu" }
    static var exampleDestinationStation: String { isZh ? "臺北" : "Taipei" }
    static var supportOnTrack: String { isZh ? "支持 OnTrack" : "Support OnTrack" }
    static var supportOnTrackFootnote: String {
        isZh
            ? "一次支持即可解鎖更多 App 圖示及鼠尾草、紫水晶、餘燼三款主題。"
            : "A one-time tip unlocks alternate app icons and the Sage, Amethyst, and Ember themes."
    }
    static var supportThanks: String { isZh ? "謝謝你支持 OnTrack" : "Thanks for supporting OnTrack" }
    static var supportThanksBody: String {
        isZh
            ? "你已解鎖更多 App 圖示及鼠尾草、紫水晶、餘燼三款主題。"
            : "You unlocked App Icon options plus the Sage, Amethyst, and Ember themes."
    }
    static var supported: String { isZh ? "已支持" : "Supported" }
    static var restorePurchases: String { isZh ? "恢復購買" : "Restore Purchases" }
    static var purchasePending: String { isZh ? "購買正在等待確認。" : "Purchase is pending confirmation." }
    static var purchaseUnavailable: String { isZh ? "目前無法購買" : "Purchase Unavailable" }
    static var purchaseProductUnavailable: String {
        isZh
            ? "目前 App Store 無法提供支持項目，請稍後再試。"
            : "Support purchases are not available from the App Store right now. Please try again later."
    }
    static var purchaseVerificationFailed: String {
        isZh
            ? "App Store 無法驗證這筆購買。若購買稍後出現，請使用恢復購買。"
            : "The App Store could not verify this purchase. If it appears later, use Restore Purchases."
    }
    static var purchaseNetworkUnavailable: String {
        isZh
            ? "無法連線到 App Store。請檢查網路後再試一次。"
            : "The App Store could not be reached. Check your connection and try again."
    }
    static var purchaseSystemUnavailable: String {
        isZh
            ? "App Store 購買服務暫時無法使用，請稍後再試。"
            : "The App Store purchase service is unavailable right now. Please try again later."
    }
    static var restoreUnavailable: String {
        isZh
            ? "目前無法檢查你的 App Store 購買紀錄，請稍後再試。"
            : "Could not check your App Store purchases right now. Please try again later."
    }
    static var noPurchasesRestored: String { isZh ? "沒有可恢復的購買。" : "No purchases to restore." }
    static var apiInvalidRequest: String {
        isZh
            ? "OnTrack 無法建立這次請求。請重新選擇車站後再試。"
            : "OnTrack could not build this request. Choose the stations again and try once more."
    }
    static var apiInvalidResponse: String {
        isZh
            ? "OnTrack 伺服器回傳了無法讀取的回應，請稍後再試。"
            : "OnTrack returned a response the app could not read. Please try again later."
    }
    static var apiInvalidData: String {
        isZh
            ? "OnTrack 收到的時刻表資料格式不正確，請稍後再試。"
            : "OnTrack received schedule data in an unexpected format. Please try again later."
    }
    static var apiNetworkUnavailable: String {
        isZh
            ? "無法連線到 OnTrack。請檢查網路後再試一次。"
            : "Could not reach OnTrack. Check your connection and try again."
    }
    static var apiServiceUnavailable: String {
        isZh
            ? "OnTrack 鐵路資料暫時忙碌，請稍後再試。"
            : "OnTrack railway data is temporarily at capacity. Please try again later."
    }
    static var apiUpstreamUnavailable: String {
        isZh
            ? "台鐵資料暫時無法使用。資料服務恢復後 OnTrack 就會正常運作。"
            : "Taiwan railway data is temporarily unavailable. OnTrack will work again when the data service recovers."
    }
    static var apiSystemDown: String {
        isZh
            ? "OnTrack 系統暫時無法取得鐵路資料，請稍後再試。"
            : "OnTrack cannot get railway data right now. Please try again later."
    }
    static var links: String { isZh ? "連結" : "Links" }
    static var support: String { isZh ? "支援" : "Support" }
    static var privacyPolicy: String { isZh ? "隱私權" : "Privacy Policy" }

    static func leaveTip(price: String) -> String {
        isZh ? "留下 \(price) 小費" : "Leave a \(price) Tip"
    }

    static var leaveTip: String { isZh ? "留下小費" : "Leave a Tip" }

    static func arrivalMessage(time: String, station: String) -> String {
        isZh ? "\(time)到\(station)" : "Arrive at \(station) by \(time)"
    }

    static func routeArrivalMessage(origin: String, destination: String, time: String) -> String {
        isZh ? "\(origin)→\(destination) \(time)到" : "\(origin) to \(destination), arrive by \(time)"
    }

    static func apiRequestFailed(statusCode: Int) -> String {
        isZh
            ? "OnTrack 請求失敗（\(statusCode)），請稍後再試。"
            : "OnTrack request failed (\(statusCode)). Please try again later."
    }

    static func apiServerMessage(_ message: String, requestId: String?) -> String {
        guard let requestId, !requestId.isEmpty else {
            return message
        }

        return isZh
            ? "\(message)\n支援代碼：\(requestId)"
            : "\(message)\nSupport code: \(requestId)"
    }

    static func trainAccessibilityLabel(
        type: String,
        number: String,
        departure: String,
        arrival: String,
        duration: String,
        price: String?,
        tripLine: String?,
        delay: Int?,
        isSelected: Bool
    ) -> String {
        let status = isSelected ? selected : ""
        let delayText: String

        if let delay, delay > 0 {
            delayText = isZh ? "誤點 \(delay) 分鐘" : "Delayed \(delay) minutes"
        } else {
            delayText = isZh ? "準點" : "On time"
        }

        if isZh {
            return [status, "\(type) \(number)", "\(departure) 出發", "\(arrival) 抵達", "車程 \(duration)", price.map { "票價 \($0)" } ?? "", tripLine ?? "", delayText]
                .filter { !$0.isEmpty }
                .joined(separator: "，")
        }

        return [status, "\(type) \(number)", "Departs \(departure)", "Arrives \(arrival)", "Duration \(duration)", price.map { "Fare \($0)" } ?? "", tripLine ?? "", delayText]
            .filter { !$0.isEmpty }
            .joined(separator: ", ")
    }
}

// TRA tariffs, shared with apps/web/src/fares.ts. Distances use tenths of a km;
// rates are hundredths of a dollar per km. Round once per ticket component.
private enum RailFare {
    enum Kind {
        case local, chu, express, card

        init?(_ type: String) {
            if type.contains("自強") || type.contains("普悠瑪") || type.contains("太魯閣") { self = .express }
            else if type.contains("莒光") { self = .chu }
            else if type.contains("區間") { self = .local }
            else { return nil }
        }

        var rates: [Int] {
            switch self {
            case .local: [218, 192, 181, 153, 142]
            case .chu: [261, 230, 217, 183, 170]
            case .express: [339, 298, 281, 237, 220]
            case .card: [218, 298, 281, 237, 220]
            }
        }

        func amount(_ km: Double) -> Int {
            var remaining = Int((km * 10).rounded())
            var total = 0
            for (width, rate) in zip([500, 500, 1000, 1000, Int.max], rates) {
                let distance = min(width, remaining)
                total += distance * rate
                remaining -= distance
                if remaining == 0 { break }
            }
            return (total + 500) / 1000
        }
    }

    static func mainLine(_ ids: String...) -> Bool {
        !ids.contains { id in
            guard let code = Int(id) else { return false }
            switch code {
            case 1191...1194, 1201...1208, 3431...3436, 4271...4272, 7331...7336, 7361...7362: return true
            default: return false
            }
        }
    }

    static func card(_ trains: [TrainInfo], fares: JourneyFares, main: Bool) -> Int? {
        let kinds = trains.compactMap { Kind($0.trainType) }
        guard kinds.count == trains.count, trains.allSatisfy(\.supportsElectronicTicket) else { return nil }
        let express = kinds.contains(.express)
        if express, let published = fares.express, published > 0 { return published }
        let km = fares.km ?? 0
        if let local = fares.local, local > 0,
           !express || (km > 0 && km <= 50) || (main && local <= 109) { return local }
        guard main, km > 0, km <= 10_000 else { return nil }
        return (express ? Kind.card : Kind.local).amount(max(km, 10))
    }

    static func ticket(_ train: TrainInfo, main: Bool, firstKm: Double?, secondKm: Double?,
                       firstPrice: Int?, secondPrice: Int?) -> TrainInfo {
        guard let change = train.transfer else { return train }
        var result = train
        let first = change.first, second = change.second
        let types = first.trainType + second.trainType
        if main, first.direction == second.direction, let a = Kind(first.trainType), let b = Kind(second.trainType),
           a != b, a == .local || b == .local, !types.contains("商務"), !types.contains("騰雲"),
           let x = firstKm, let y = secondKm, x > 0, y > 0, x + y <= 10_000 {
            result.price = x + y < 10 ? (a == .local ? b : a).amount(10) : a.amount(x) + b.amount(y)
        } else if let left = firstPrice, let right = secondPrice, left > 0, right > 0, left <= Int.max - right {
            result.price = left + right
            result.splitFare = true
        }
        return result
    }
}

extension TrainDisplay {
    static func pricedTransfer(_ train: TrainInfo, firstSchedule: ScheduleResponse, secondSchedule: ScheduleResponse) -> TrainInfo {
        guard let change = train.transfer, train.price == nil,
              firstSchedule.destination.id == change.viaId, secondSchedule.origin.id == change.viaId,
              firstSchedule.date == secondSchedule.date else { return train }
        let main = RailFare.mainLine(firstSchedule.origin.id, change.viaId, secondSchedule.destination.id)
        return RailFare.ticket(
            train, main: main, firstKm: firstSchedule.journeyFares?.km, secondKm: secondSchedule.journeyFares?.km,
            firstPrice: change.first.price ?? firstSchedule.trains.first { $0.id == change.first.id }?.price,
            secondPrice: change.second.price ?? secondSchedule.trains.first { $0.id == change.second.id }?.price
        )
    }

    private struct Leg {
        let train: TrainInfo
        let start, end: Int
        var stopIds: [String]?
        var km: Double?

        init?(_ train: TrainInfo, stopIds: [String]? = nil, km: Double? = nil) {
            let delay = train.delay ?? 0
            guard train.canBoard, !train.trainNo.isEmpty, (0..<1440).contains(delay) else { return nil }
            self.train = train
            self.stopIds = stopIds
            self.km = km
            start = timeToMinutes(train.departureTime) + delay
            end = timeToMinutes(train.arrivalTime) + delay
            guard start < end, end < 1440 else { return nil }
        }
    }

    private struct Journey {
        let first: Leg
        var second: Leg?
        var viaId = ""
        var start: Int { first.start }
        var end: Int { second?.end ?? first.end }
        var wait: Int { (second?.start ?? first.end) - first.end }
    }

    static func journeys(schedule: ScheduleResponse, stations: [Station], targetTime: String,
                         timeMode: TimeMode, electronicTicketOnly: Bool, minimumWait: Int) -> DisplaySchedule {
        let main = RailFare.mainLine(schedule.origin.id, schedule.destination.id)
        var fares = schedule.journeyFares ?? JourneyFares()
        if fares.local == nil {
            fares.local = schedule.trains.first { $0.trainType.contains("區間") && ($0.price ?? 0) > 0 }?.price
        }
        var direct = schedule.trains
        if electronicTicketOnly {
            direct = direct.filter(\.supportsElectronicTicket).map { train in
                var row = train
                row.price = RailFare.card([train], fares: fares, main: main)
                return row
            }
        }
        guard minimumWait > 0 else {
            return displaySchedule(trains: direct, targetTime: targetTime, timeMode: timeMode.scheduleMode)
        }

        let latest = timeMode == .arrival || timeMode == .lastTrain
        let target = timeToMinutes(targetTime)
        func eligible(_ trip: Journey) -> Bool {
            timeMode == .arrival ? trip.end <= target : timeMode == .lastTrain || trip.start >= target
        }
        func precedes(_ a: Journey, _ b: Journey) -> Bool {
            if latest && a.start != b.start { return a.start > b.start }
            if a.end != b.end { return a.end < b.end }
            if a.start != b.start { return a.start > b.start }
            return a.wait > b.wait
        }
        let directs = direct.compactMap { train in Leg(train).map { Journey(first: $0) } }
            .filter(eligible).sorted(by: precedes)
        let names = Dictionary(stations.map { station in
            let display = station.displayName
            return (station.id, display.isEmpty ? station.name : display)
        }, uniquingKeysWith: { first, _ in first })
        let origin = schedule.origin.displayName
        let destination = schedule.destination.displayName
        func name(_ id: String) -> String { names[id] ?? id }

        func legs(_ trains: [ConnectionTrain], first: Bool) -> [String: [Leg]] {
            var result: [String: [Leg]] = [:]
            for train in trains {
                guard !train.trainNo.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                      !train.trainType.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
                for call in train.calls {
                    guard !call.id.isEmpty, call.id != schedule.origin.id, call.id != schedule.destination.id else { continue }
                    let row = TrainInfo(
                        trainNo: train.trainNo, trainType: train.trainType, direction: train.direction,
                        originStation: first ? origin : name(call.id),
                        destinationStation: first ? name(call.id) : destination,
                        departureTime: first ? train.anchor : call.time, arrivalTime: first ? call.time : train.anchor,
                        tripLine: nil, price: call.price, delay: train.delay,
                        status: train.status ?? (train.delay.map { $0 > 0 ? .delayed : .onTime } ?? .unknown),
                        suspension: train.suspension, terminusId: train.terminusId
                    )
                    guard !electronicTicketOnly || row.supportsElectronicTicket,
                          let leg = Leg(row, stopIds: train.stopIds, km: call.km) else { continue }
                    result[call.id, default: []].append(leg)
                }
            }
            return result
        }

        let connections = schedule.connections?.failed == true ? nil : schedule.connections
        let inbound = legs(connections?.first ?? [], first: true)
        let outbound = legs(connections?.second ?? [], first: false)
        // Keep only the best interchange for each pair. A longer connection wins a timing tie.
        var best: [String: Journey] = [:]
        for via in inbound.keys.sorted() {
            guard let next = outbound[via] else { continue }
            let onward = next.sorted { $0.start < $1.start }
            for a in inbound[via] ?? [] {
                for b in onward {
                    let wait = b.start - a.end
                    if wait > 120 { break }
                    guard wait >= minimumWait, a.train.id != b.train.id else { continue }
                    let trip = Journey(first: a, second: b, viaId: via)
                    guard eligible(trip) else { continue }
                    if let baseline = directs.first, latest ? trip.start <= baseline.start : trip.end >= baseline.end { continue }
                    let key = a.train.id + ":" + b.train.id
                    if let existing = best[key], !precedes(trip, existing) { continue }
                    best[key] = trip
                }
            }
        }

        var rows: [TrainInfo] = []
        for journey in best.values.sorted(by: {
            if precedes($0, $1) { return true }
            if precedes($1, $0) { return false }
            return ($0.first.train.id, $0.second?.train.id ?? "") < ($1.first.train.id, $1.second?.train.id ?? "")
        }).prefix(directs.isEmpty ? 3 : 2) {
            guard let second = journey.second else { continue }
            let first = journey.first, via = journey.viaId
            func stops(_ leg: Leg, reverse: Bool) -> [String]? {
                guard let ids = leg.stopIds, let index = ids.firstIndex(of: via) else { return nil }
                let names = ids[..<index].map(name)
                return reverse ? Array(names.reversed()) : names
            }
            func clock(_ time: Int) -> String { String(format: "%02d:%02d", time / 60, time % 60) }
            let transfer = TrainTransfer(
                first: first.train, second: second.train, viaId: via, via: name(via),
                reach: clock(first.end), leave: clock(second.start), wait: journey.wait,
                firstStops: stops(first, reverse: false), secondStops: stops(second, reverse: true)
            )
            var row = TrainInfo(
                trainNo: [first.train.id, via, second.train.id].joined(separator: ":"),
                trainType: first.train.trainType, direction: first.train.direction,
                originStation: first.train.originStation, destinationStation: second.train.destinationStation,
                departureTime: clock(journey.start), arrivalTime: clock(journey.end),
                tripLine: nil, price: nil, delay: nil, status: .unknown, transfer: transfer
            )
            let trains = [first.train, second.train]
            if electronicTicketOnly {
                row.price = RailFare.card(trains, fares: fares, main: main)
            } else if main, first.train.direction == second.train.direction,
                      trains.allSatisfy({ $0.trainType.contains("區間") }), let local = fares.local, local > 0 {
                row.price = local
            } else {
                row = RailFare.ticket(row, main: main && RailFare.mainLine(via), firstKm: first.km, secondKm: second.km,
                                      firstPrice: first.train.price, secondPrice: second.train.price)
            }
            rows.append(row)
        }
        rows += directs.prefix(3 - rows.count).map { $0.first.train }
        return DisplaySchedule(trains: rows, recommendedTrain: rows.first)
    }
}
