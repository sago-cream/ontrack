import Foundation

enum ScheduleAcquisitionTests {
    static func run() async throws {
        let parser = ISO8601DateFormatter()
        let midnight = parser.date(from: "2027-01-01T00:05:00+08:00")!
        let yesterday = TimeSelection(mode: .arrival, date: parser.date(from: "2026-12-31T09:00:00+08:00")!)
        let rolled = yesterday.rolledForward(at: midnight)
        expect(rolled.scheduleTime == "09:00" && rolled.mode == .arrival, "preserve selected hour and mode")
        expect(Formatters.scheduleDate.string(from: rolled.date) == "2027-01-01", "advance expired day in Taipei")
        expect(rolled.rolledForward(at: midnight) == rolled, "keep valid service dates")
        try await returnsReadyScheduleWithoutRetry()
        try await retriesWarmingForegroundSchedule()
        try await stopsAfterWidgetRetryBudget()
        try await propagatesCancellationDuringBackoff()
        try transferJourneys()
        await legacyConnections()
        print("ScheduleAcquisitionTests passed")
    }

    private static func returnsReadyScheduleWithoutRetry() async throws {
        let script = FetchScript(responses: [response(status: .hit)])
        let acquisition = acquisition(script: script)

        let result = try await acquisition.load(
            route: route,
            date: Date(),
            intent: .foreground(refreshLive: true)
        )

        expect(result?.meta?.scheduleCacheStatus == .hit, "a ready schedule should return immediately")
        let refreshes = await script.refreshLiveValues
        expect(refreshes == [true], "foreground refresh should refresh live data once")
        let sleeps = await script.sleepValues
        expect(sleeps.isEmpty, "a ready schedule should not back off")
    }

    private static func retriesWarmingForegroundSchedule() async throws {
        let script = FetchScript(responses: [
            response(status: .warming),
            response(status: .warming),
            response(status: .hit),
        ])
        let result = try await acquisition(script: script).load(
            route: route,
            date: Date(),
            intent: .foreground(refreshLive: true)
        )

        expect(result?.meta?.scheduleCacheStatus == .hit, "foreground acquisition should retry warming data")
        let refreshes = await script.refreshLiveValues
        expect(refreshes == [true, false, false], "only the first attempt should refresh live data")
        let sleeps = await script.sleepValues
        expect(sleeps == [4_000_000_000, 4_000_000_000], "foreground backoff should retain its budget")
    }

    private static func stopsAfterWidgetRetryBudget() async throws {
        let script = FetchScript(responses: [
            response(status: .warming),
            response(status: .warming),
            response(status: .hit),
        ])
        let result = try await acquisition(script: script).load(
            route: route,
            date: Date(),
            intent: .widget
        )

        expect(result == nil, "widget acquisition should stop after two warming responses")
        let refreshes = await script.refreshLiveValues
        expect(refreshes == [false, false], "widget acquisition should not force live refresh")
        let sleeps = await script.sleepValues
        expect(sleeps == [2_000_000_000], "widget backoff should retain its shorter budget")
    }

    private static func propagatesCancellationDuringBackoff() async throws {
        let script = FetchScript(responses: [response(status: .warming)])
        let acquisition = ScheduleAcquisition(
            fetch: { try await script.fetch(origin: $0, destination: $1, date: $2, refreshLive: $3) },
            sleep: { _ in throw CancellationError() }
        )

        do {
            _ = try await acquisition.load(route: route, date: Date(), intent: .widget)
            fatalError("cancellation should escape schedule acquisition")
        } catch is CancellationError {
            return
        }
    }

    private static func acquisition(script: FetchScript) -> ScheduleAcquisition {
        ScheduleAcquisition(
            fetch: { try await script.fetch(origin: $0, destination: $1, date: $2, refreshLive: $3) },
            sleep: { nanoseconds in await script.recordSleep(nanoseconds) }
        )
    }

    private static let origin = Station(
        id: "1000",
        name: "臺北",
        nameEn: "Taipei",
        lat: 25.04775,
        lon: 121.51711
    )
    private static let destination = Station(
        id: "1210",
        name: "新竹",
        nameEn: "Hsinchu",
        lat: 24.80157,
        lon: 120.97157
    )
    private static let route = StationChoice.Route(origin: origin, destination: destination)

    private static func response(status: ScheduleCacheStatus) -> ScheduleResponse {
        ScheduleResponse(
            date: "2026-08-25",
            origin: origin,
            destination: destination,
            trains: [],
            meta: ScheduleMeta(
                scheduleCacheStatus: status,
                scheduleSnapshotFetchedAt: nil,
                liveDataStatus: .fresh,
                liveDataFetchedAt: nil,
                liveDataAgeSeconds: 0
            )
        )
    }

    private static func expect(_ condition: @autoclosure () -> Bool, _ message: String) {
        guard condition() else {
            fatalError(message)
        }
    }
}

private actor FetchScript {
    private var responses: [ScheduleResponse]
    var refreshLiveValues: [Bool] = []
    var sleepValues: [UInt64] = []

    init(responses: [ScheduleResponse]) {
        self.responses = responses
    }

    func recordSleep(_ ns: UInt64) { sleepValues.append(ns) }

    func fetch(
        origin: Station,
        destination: Station,
        date: Date,
        refreshLive: Bool
    ) async throws -> ScheduleResponse {
        refreshLiveValues.append(refreshLive)
        return responses.removeFirst()
    }
}

extension ScheduleAcquisitionTests {
    private static func transferJourneys() throws {
        let json = """
        {
          "date":"2026-08-25",
          "origin":{"id":"1000","name":"臺北","nameEn":"Taipei"},
          "destination":{"id":"3300","name":"臺中","nameEn":"Taichung"},
          "trains":[null,{},{"trainNo":"131","trainType":"自強","direction":1,"originStation":"臺北",
            "destinationStation":"臺中","departureTime":"10:00","arrivalTime":"12:04","terminusId":"4400",
            "price":500,"status":"on-time"}],
          "connections":{
            "first":[null,{},{"trainNo":"1100","trainType":"區間","direction":1,"anchor":"09:45",
              "calls":[null,["bad"],["1020","09:55",22,7.2]],"stopIds":["1010","1020"],"terminusId":"1210"}],
            "second":[{"trainNo":"130","trainType":"自強","direction":1,"anchor":"11:45",
              "calls":[["1020","10:02",480,157.4]],"stopIds":["3230","3160","1020"],"terminusId":"4400"}]
          },
          "journeyFares":{"km":164.6,"local":322}
        }
        """
        func decode(_ source: String) throws -> ScheduleResponse {
            try JSONDecoder().decode(ScheduleResponse.self, from: Data(source.utf8))
        }
        let sample = try decode(json)
        let partial = try decode(json.replacingOccurrences(of: "\"originStation\":\"臺北\",", with: "")
            .replacingOccurrences(of: "\"local\":322", with: "\"local\":322,\"express\":\"n/a\""))
        expect(partial.trains.count == 1 && partial.journeyFares?.local == 322 && partial.journeyFares?.express == nil,
               "missing station labels and malformed one-class fare should preserve valid data")
        let via = Station(id: "1020", name: "板橋", nameEn: "Banqiao", lat: nil, lon: nil)
        func plan(_ response: ScheduleResponse, _ wait: Int = 5, card: Bool = false,
                  mode: TimeMode = .departure, time: String = "09:40") -> DisplaySchedule {
            TrainDisplay.journeys(schedule: response, stations: [origin, via, via, response.destination],
                                  targetTime: time, timeMode: mode, electronicTicketOnly: card, minimumWait: wait)
        }
        let received = ISO8601DateFormatter().date(from: "2026-12-28T08:40:00+08:00")!
        let onwardDelay = try decode(json.replacingOccurrences(of: "10:02", with: "09:54")
            .replacingOccurrences(of: #""anchor":"11:45""#, with: #""anchor":"11:45","delay":6"#)
            .replacingOccurrences(of: #""connections":{"#, with: #""meta":{"scheduleCacheStatus":"hit","liveDataStatus":"fresh","liveDataAgeSeconds":540},"connections":{"#))
        let deadline = received.addingTimeInterval(60)
        expect(onwardDelay.nextPredictionExpiry(received: received, after: received) == deadline, "honor live age at peak")
        expect(plan(onwardDelay.projected(received: received, at: received)).recommendedTrain?.transfer != nil, "valid while onwardDelay")
        expect(plan(onwardDelay.projected(received: received, at: deadline)).recommendedTrain?.id == "131", "expired delay cannot create a change")
        let ranked = plan(sample)
        expect(ranked.trains.map(\.id) == ["1100:1020:130", "131"], "keep faster transfer and direct alternative")
        let row = ranked.trains[0]
        expect(row.price == 496 && !row.splitFare, "mixed-class minimum applies once")
        expect(row.transfer?.firstStops == ["1010"] && row.transfer?.secondStops == ["3160", "3230"], "travel order")
        expect(row.transfer?.via == via.displayName && row.transfer?.first.originStation == origin.displayName, "localized route")
        expect(row.transfer?.reach == "09:55" && row.transfer?.leave == "10:02" && row.transfer?.wait == 7, "change times")
        expect(ranked.trains[1].terminusId == "4400", "direct terminus differs from passenger destination")
        expect(plan(sample, 0).recommendedTrain?.id == "131", "transfer switch off")
        expect(plan(sample, 7).recommendedTrain?.id == row.id, "exact minimum allowed")
        expect(plan(sample, 8).recommendedTrain?.id == "131", "short change hidden")
        expect(plan(sample, card: true).trains.map(\.price) == [440, 440], "single card journey across both trains")
        expect(plan(sample, mode: .arrival, time: "11:50").recommendedTrain?.id == row.id, "reach destination in time")
        expect(plan(sample, mode: .arrival, time: "11:44").trains.isEmpty, "arriving too late")
        expect(plan(sample, mode: .lastTrain, time: "23:59").recommendedTrain?.id == "131", "latest departure wins")
        expect(plan(sample, time: "10:01").trains.isEmpty, "no departures remaining")
        expect(plan(sample, 0, mode: .lastTrain, time: "23:59").recommendedTrain?.id == "131", "direct last train")

        for (old, new) in [
            ("09:55", "09:58"), ("09:55", "--:--"), ("09:55", "09:44"), ("09:55", "24:01"), ("09:55", "+1:05"),
            ("12:04", "11:45"), ("12:04", "11:40"), ("1100", "130"),
            ("\"anchor\":\"09:45\"", "\"anchor\":\"09:45\",\"delay\":4"),
            ("\"anchor\":\"11:45\"", "\"anchor\":\"11:45\",\"status\":\"cancelled\""),
            ("\"anchor\":\"09:45\"", "\"anchor\":\"09:45\",\"suspension\":\"full\""),
            ("\"connections\":{", "\"connections\":null,\"unused\":{"),
            ("\"connections\":{", "\"connections\":{\"failed\":true,"),
            ("\"first\":[", "\"first\":false,\"invalid\":["),
        ] {
            let altered = try decode(json.replacingOccurrences(of: old, with: new))
            expect(plan(altered).trains.map(\.id) == ["131"], "unsafe transfer hidden for \(new)")
        }
        let delayed = try decode(json.replacingOccurrences(of: "\"anchor\":\"09:45\"", with: "\"anchor\":\"09:45\",\"delay\":2"))
        let adjusted = plan(delayed).recommendedTrain
        expect(adjusted?.departureTime == "09:47" && adjusted?.transfer?.wait == 5, "delay applied exactly once")
        let restricted = try decode(json.replacingOccurrences(of: "自強", with: "新自強(3000)"))
        expect(plan(restricted, card: true).trains.isEmpty, "card restrictions on all trains")
        var incomplete = try decode(json.replacingOccurrences(of: ",22,7.2", with: "").replacingOccurrences(of: ",480,157.4", with: ""))
        guard let unpaid = plan(incomplete).recommendedTrain, let change = unpaid.transfer else { fatalError("missing two-field tuples") }
        expect(unpaid.price == nil && !unpaid.splitFare, "unpriced connection has no fabricated fare")
        func priced(_ km1: Double?, _ km2: Double?) -> TrainInfo {
            var a = change.first, b = change.second
            a.price = 22
            b.price = 34
            let first = ScheduleResponse(date: sample.date, origin: origin, destination: via, trains: [a], meta: nil,
                                         journeyFares: JourneyFares(km: km1))
            let second = ScheduleResponse(date: sample.date, origin: via, destination: sample.destination, trains: [b],
                                          meta: nil, journeyFares: JourneyFares(km: km2))
            return TrainDisplay.pricedTransfer(unpaid, firstSchedule: first, secondSchedule: second)
        }
        expect(priced(5.4, 7.2).price == 36, "short mixed fare")
        expect(priced(2.4, 7.2).price == 34, "single minimum")
        expect(priced(nil, nil).price == 56 && priced(nil, nil).splitFare, "split fare without distances")
        for (km, expected) in [(7.2, 22), (50.0, 109), (51.0, 112), (140.6, 372), (164.6, 440)] {
            incomplete.journeyFares = JourneyFares(km: km)
            expect(plan(incomplete, card: true).trains.allSatisfy { $0.price == expected }, "card tariff at \(km)")
        }
        incomplete.journeyFares = nil
        expect(plan(incomplete, card: true).trains.allSatisfy { $0.price == nil }, "no invented card fare")
        incomplete.journeyFares = JourneyFares(km: 164.6, express: 123)
        expect(plan(incomplete, card: true).trains.allSatisfy { $0.price == 123 }, "published fare wins")
    }
}

private actor LegacyCalls {
    var routes: [String] = []
    func record(_ from: Station, _ to: Station) { routes.append(from.id + "-" + to.id) }
}

extension ScheduleAcquisitionTests {
    private static func legacyConnections() async {
        let original = response(status: .hit)
        let via = Station(id: "1020", name: "板橋", nameEn: "Banqiao", lat: 25.01, lon: 121.46)
        let stations = [
            origin, destination, via, via,
            Station(id: "1080", name: "桃園", nameEn: "Taoyuan", lat: 24.99, lon: 121.31),
            Station(id: "1100", name: "中壢", nameEn: "Zhongli", lat: 24.95, lon: 121.22),
            Station(id: "4400", name: "高雄", nameEn: "Kaohsiung", lat: 22.64, lon: 120.3),
            Station(id: "1040", name: "樹林", nameEn: "Shulin", lat: 24.99, lon: 121.42),
        ]
        let warming = FetchScript(responses: [ScheduleCacheStatus.warming, .hit].map { status in
            ScheduleResponse(date: original.date, origin: origin, destination: via, trains: [], meta: response(status: status).meta)
        })
        let retry = ScheduleAcquisition(fetch: { from, to, date, refresh in
            if from.id == origin.id {
                return try await warming.fetch(origin: from, destination: to, date: date, refreshLive: refresh)
            }
            return ScheduleResponse(date: original.date, origin: from, destination: to, trains: [], meta: nil)
        }, sleep: { await warming.recordSleep($0) })
        let recovered = await retry.withLegacyConnections(original, stations: [via], date: Date())
        let waits = await warming.sleepValues
        let refreshes = await warming.refreshLiveValues
        expect(recovered.connections?.failed == false && waits == [4_000_000_000] && refreshes == [false, false],
               "only the warming legacy leg retries without a manual refresh")

        let calls = LegacyCalls()
        let acquisition = ScheduleAcquisition(fetch: { from, to, _, refresh in
            precondition(!refresh)
            await calls.record(from, to)
            let first = from.id == origin.id
            let hub = first ? to.id : from.id
            if hub == "1080" { throw URLError(.timedOut) }
            let train = TrainInfo(
                trainNo: first ? "123" : "456", trainType: first ? "區間" : "自強", direction: 1,
                originStation: from.name, destinationStation: to.name,
                departureTime: first ? "09:45" : "10:02", arrivalTime: first ? "09:55" : "11:45",
                tripLine: nil, price: first ? 22 : 480, delay: first ? 1 : nil,
                status: hub == "1100" ? .cancelled : .unknown,
                suspension: hub == "1100" ? "full" : nil, terminusId: first ? "1210" : "4400"
            )
            return ScheduleResponse(date: original.date, origin: from, destination: to, trains: [train], meta: nil,
                                    journeyFares: JourneyFares(km: first ? 7.2 : 157.4))
        }, sleep: { _ in fatalError("legacy probes should not trigger retries") })

        for failed in [true, false] {
            var ready = original
            ready.connections = TrainConnections(first: [], second: [], failed: failed)
            let result = await acquisition.withLegacyConnections(ready, stations: stations, date: Date())
            expect(result.connections?.limited == false, "no fallback when modern Worker has an explicit result")
        }
        _ = await acquisition.withLegacyConnections(response(status: .warming), stations: stations, date: Date())
        let before = await calls.routes
        expect(before.isEmpty, "do not probe warming or modern responses")
        let result = await acquisition.withLegacyConnections(original, stations: stations, date: Date())
        let routes = await calls.routes
        expect(routes.count == 6 && Set(routes).count == 6, "probe two legs for each unique candidate")
        expect(!routes.contains { $0.contains("4400") || $0.contains("1040") }, "exclude distant and minor stops")
        expect(result.connections?.limited == true && result.connections?.failed == false, "retain partial results")
        let display = TrainDisplay.journeys(schedule: result, stations: stations, targetTime: "09:40",
                                           timeMode: .departure, electronicTicketOnly: false, minimumWait: 5)
        expect(display.trains.map(\.id) == ["123:1020:456"], "only usable legacy interchange should appear")
        expect(display.recommendedTrain?.price == 496, "reuse fetched leg distances")
        expect(display.recommendedTrain?.transfer?.wait == 6, "keep legacy delay")
        expect(display.recommendedTrain?.transfer?.second.terminusId == "4400", "keep legacy terminus")
    }
}
