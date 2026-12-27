import Foundation

enum ScheduleAcquisitionTests {
    static func run() async throws {
        try await returnsReadyScheduleWithoutRetry()
        try await retriesWarmingForegroundSchedule()
        try await stopsAfterWidgetRetryBudget()
        try await propagatesCancellationDuringBackoff()
        try transferJourneys()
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
        expect(script.refreshLiveValues == [true], "foreground refresh should refresh live data once")
        expect(script.sleepValues.isEmpty, "a ready schedule should not back off")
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
        expect(script.refreshLiveValues == [true, false, false], "only the first attempt should refresh live data")
        expect(script.sleepValues == [4_000_000_000, 4_000_000_000], "foreground backoff should retain its budget")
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
        expect(script.refreshLiveValues == [false, false], "widget acquisition should not force live refresh")
        expect(script.sleepValues == [2_000_000_000], "widget backoff should retain its shorter budget")
    }

    private static func propagatesCancellationDuringBackoff() async throws {
        let script = FetchScript(responses: [response(status: .warming)])
        let acquisition = ScheduleAcquisition(
            fetch: script.fetch,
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
            fetch: script.fetch,
            sleep: { nanoseconds in script.sleepValues.append(nanoseconds) }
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

private final class FetchScript {
    private var responses: [ScheduleResponse]
    var refreshLiveValues: [Bool] = []
    var sleepValues: [UInt64] = []

    init(responses: [ScheduleResponse]) {
        self.responses = responses
    }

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
        let via = Station(id: "1020", name: "板橋", nameEn: "Banqiao", lat: nil, lon: nil)
        func plan(_ response: ScheduleResponse, _ wait: Int = 5, card: Bool = false,
                  mode: TimeMode = .departure, time: String = "09:40") -> DisplaySchedule {
            TrainDisplay.journeys(schedule: response, stations: [origin, via, via, response.destination],
                                  targetTime: time, timeMode: mode, electronicTicketOnly: card, minimumWait: wait)
        }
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
            ("09:55", "09:58"), ("09:55", "--:--"), ("09:55", "09:44"), ("09:55", "24:01"),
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
