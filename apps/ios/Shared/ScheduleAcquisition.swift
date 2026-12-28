import Foundation

struct ScheduleAcquisition {
    enum Intent {
        case foreground(refreshLive: Bool)
        case widget

        fileprivate var maximumAttempts: Int {
            switch self {
            case .foreground:
                3
            case .widget:
                2
            }
        }

        fileprivate var retryDelayNanoseconds: UInt64 {
            switch self {
            case .foreground:
                4_000_000_000
            case .widget:
                2_000_000_000
            }
        }

        fileprivate var refreshesLiveData: Bool {
            switch self {
            case let .foreground(refreshLive):
                refreshLive
            case .widget:
                false
            }
        }
    }

    typealias Fetch = @Sendable (
        _ origin: Station,
        _ destination: Station,
        _ date: Date,
        _ refreshLive: Bool
    ) async throws -> ScheduleResponse

    typealias Sleep = @Sendable (_ nanoseconds: UInt64) async throws -> Void

    private let fetch: Fetch
    private let sleep: Sleep

    init(includeTransfers: Bool = false) {
        fetch = { origin, destination, date, refreshLive in
            try await APIClient.shared.schedule(
                origin: origin,
                destination: destination,
                date: date,
                refreshLive: refreshLive,
                includeTransfers: includeTransfers
            )
        }
        sleep = { nanoseconds in
            try await Task.sleep(nanoseconds: nanoseconds)
        }
    }

    init(
        fetch: @escaping Fetch,
        sleep: @escaping Sleep
    ) {
        self.fetch = fetch
        self.sleep = sleep
    }

    func load(
        route: StationChoice.Route,
        date: Date,
        intent: Intent
    ) async throws -> ScheduleResponse? {
        for attempt in 0..<intent.maximumAttempts {
            try Task.checkCancellation()
            let response = try await fetch(
                route.origin,
                route.destination,
                date,
                intent.refreshesLiveData && attempt == 0
            )

            guard response.meta?.scheduleCacheStatus == .warming else {
                return response
            }

            if attempt < intent.maximumAttempts - 1 {
                try await sleep(intent.retryDelayNanoseconds)
            }
        }

        return nil
    }
}

extension ScheduleAcquisition {
    // Legacy Workers serve only station pairs. Probe the three nearest useful
    // interchanges, retrying only warming legs without manual live refresh.
    func withLegacyConnections(_ schedule: ScheduleResponse, stations: [Station], date: Date) async -> ScheduleResponse {
        guard schedule.connections == nil, schedule.meta?.scheduleCacheStatus != .warming,
              !Task.isCancelled else { return schedule }
        let origin = schedule.origin, destination = schedule.destination
        let hubs = Self.legacyHubs(origin: origin, destination: destination, stations: stations)
        let started = Date()
        typealias Pair = (first: ScheduleResponse, second: ScheduleResponse)
        let pairs = await withTaskGroup(of: Pair?.self, returning: [Pair].self) { group in
            for hub in hubs {
                group.addTask {
                    do {
                        try Task.checkCancellation()
                        async let inbound = load(route: .init(origin: origin, destination: hub), date: date,
                                                 intent: .foreground(refreshLive: false))
                        async let outbound = load(route: .init(origin: hub, destination: destination), date: date,
                                                  intent: .foreground(refreshLive: false))
                        let pair = try await (inbound, outbound)
                        guard let a = pair.0, let b = pair.1, a.origin.id == origin.id, a.destination.id == hub.id,
                              b.origin.id == hub.id, b.destination.id == destination.id,
                              a.date == schedule.date, b.date == schedule.date else { return nil }
                        return (a, b)
                    } catch {
                        return nil
                    }
                }
            }
            var pairs: [Pair] = []
            for await pair in group {
                if let pair { pairs.append(pair) }
            }
            return pairs
        }
        guard !Task.isCancelled else { return schedule }
        var result = schedule
        result.connections = TrainConnections(
            first: pairs.flatMap { Self.legacyLegs($0.first, first: true, started: started) },
            second: pairs.flatMap { Self.legacyLegs($0.second, first: false, started: started) },
            failed: !hubs.isEmpty && pairs.isEmpty,
            limited: true
        )
        return result
    }

    private static func legacyLegs(_ response: ScheduleResponse, first: Bool, started: Date) -> [ConnectionTrain] {
        let deadline = response.meta?.predictionDeadline(received: started) ?? .distantPast
        let via = first ? response.destination.id : response.origin.id
        return response.trains.map { train in
            let time = first ? train.arrivalTime : train.departureTime
            return ConnectionTrain(
                trainNo: train.trainNo, trainType: train.trainType, direction: train.direction,
                anchor: first ? train.departureTime : train.arrivalTime,
                calls: [ConnectionCall(via, time, train.price, response.journeyFares?.km)],
                delay: train.delay, terminusId: train.terminusId,
                predictionDeadline: deadline, status: train.status, suspension: train.suspension
            )
        }
    }

    private static func legacyHubs(origin: Station, destination: Station, stations: [Station]) -> [Station] {
        let names: Set<String> = [
            "臺北", "板橋", "桃園", "中壢", "新竹", "竹南", "苗栗", "豐原", "臺中", "彰化", "二水", "斗六", "嘉義",
            "臺南", "新左營", "高雄", "屏東", "枋寮", "臺東", "花蓮", "蘇澳新", "宜蘭", "瑞芳", "八堵", "七堵", "南港",
        ]
        func distance(_ a: Station, _ b: Station) -> Double {
            guard let x = a.lat, let y = b.lat, let u = a.lon, let v = b.lon else { return .infinity }
            return hypot(x - y, (u - v) * 0.91)
        }
        func cost(_ hub: Station) -> Double {
            let a = distance(origin, hub), b = distance(hub, destination)
            guard a.isFinite, b.isFinite else { return .infinity }
            return a + b + 0.25 * abs(a - b)
        }
        var seen: Set<String> = [origin.id, destination.id]
        let candidates = stations.filter {
            names.contains($0.name.replacingOccurrences(of: "台", with: "臺")) && seen.insert($0.id).inserted
        }
        return Array(candidates.sorted { cost($0) < cost($1) }.prefix(3))
    }
}
