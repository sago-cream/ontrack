import Foundation

enum WidgetSnapshotProjectionTests {
    static func run() {
        keepsFreshLiveStatusAndAdjustedShareText()
        removesExpiredLiveStatusBeforeProjection()
        ignoresCancelledRecommendedTrains()
        removesLiveStatusFromStoredSnapshots()
        serviceAvailability()
        sharesTransferUsingSavedFormat()
        print("WidgetSnapshotProjectionTests passed")
    }

    private static func keepsFreshLiveStatusAndAdjustedShareText() {
        let snapshot = project(
            source: .selected(primary: delayedTrain, cards: [delayedTrain]),
            projectedAt: fetchedAt
        )

        expect(snapshot?.delayMinutes == 5, "fresh live delay should reach the widget snapshot")
        expect(snapshot?.shareMessage.contains("10:05") == true, "fresh share text should use adjusted arrival")
    }

    private static func removesExpiredLiveStatusBeforeProjection() {
        let snapshot = project(
            source: .selected(primary: delayedTrain, cards: [delayedTrain]),
            projectedAt: fetchedAt.addingTimeInterval(901)
        )

        expect(snapshot?.delayMinutes == nil, "expired live delay should not reach the widget snapshot")
        expect(snapshot?.shareMessage.contains("10:00") == true, "expired share text should use scheduled arrival")
    }

    private static func ignoresCancelledRecommendedTrains() {
        let cancelled = train(number: "100", departure: "09:00", arrival: "09:50", delay: 0, status: .cancelled)
        let running = train(number: "200", departure: "09:10", arrival: "10:00", delay: 0, status: .onTime)
        let snapshot = project(
            source: .recommended(
                trains: [cancelled, running],
                targetTime: "08:55",
                timeMode: .departure
            ),
            projectedAt: fetchedAt
        )

        expect(snapshot?.trainIdentifier.contains("200") == true, "cancelled trains should not be recommended")
    }

    private static func removesLiveStatusFromStoredSnapshots() {
        let snapshot = project(
            source: .selected(primary: delayedTrain, cards: [delayedTrain]),
            projectedAt: fetchedAt
        )
        let displayed = WidgetSnapshotProjection.storedSnapshot(
            snapshot,
            displayedAt: fetchedAt.addingTimeInterval(901)
        )

        expect(displayed?.matches(origin: origin.id, destination: destination.id, date: fetchedAt) == true, "preserve the saved route")
        expect(displayed?.matches(origin: "different", destination: destination.id, date: fetchedAt) == false, "reject another route")
        let midnight = Formatters.taipeiCalendar.dateInterval(of: .day, for: fetchedAt)!.end
        expect(displayed?.endOfService == midnight, "offline fallback expires at Taipei midnight")
        expect(WidgetSnapshotProjection.storedSnapshot(displayed, displayedAt: midnight) == nil, "never show yesterday's trip")
        expect(displayed?.shareMessage.contains("10:00") == true, "stored text must lose expired delay")
        let old = ScheduleMeta(scheduleCacheStatus: .hit, scheduleSnapshotFetchedAt: nil, liveDataStatus: .fresh,
                               liveDataFetchedAt: nil, liveDataAgeSeconds: 14 * 60)
        let aged = WidgetSnapshotProjection.snapshot(
            source: .selected(primary: delayedTrain, cards: [delayedTrain]), origin: origin, destination: destination,
            meta: old, projectedAt: fetchedAt, fetchedAt: fetchedAt,
            message: .init(template: "{{arrivalTime}}", legacyFormatRaw: "arrivalOnly"))
        expect(WidgetSnapshotProjection.storedSnapshot(aged, displayedAt: fetchedAt.addingTimeInterval(61))?.shareMessage == "10:00", "do not reset original live age")
        expect(displayed?.delayMinutes == nil, "stale stored primary delay should be removed")
        expect(displayed?.trainCards?.first?.delayMinutes == nil, "stale stored card delays should be removed")
    }

    private static func serviceAvailability() {
        let cancelled = train(number: "125", departure: "09:38", arrival: "10:54", delay: 4, status: .cancelled)
        let running = train(number: "126", departure: "09:54", arrival: "11:10", delay: 0, status: .onTime)
        for mode in [TimeMode.now, .departure, .arrival, .lastTrain] {
            let display = TrainDisplay.displaySchedule(trains: [cancelled], targetTime: "09:41", timeMode: mode)
            expect(display.trains.map(\.trainNo) == ["125"] && display.recommendedTrain == nil, "cancelled rows stay visible without becoming recommendations")
        }
        for flag in ["full", "origin-stop", "destination-stop"] {
            var confirmed = running
            confirmed.suspension = flag
            expect(!confirmed.canBoard, "explicit journey cancellation must be excluded even without a cancelled status")
        }
        let display = TrainDisplay.displaySchedule(trains: [cancelled, running], targetTime: "09:41", timeMode: .departure)
        expect(display.trains.map(\.trainNo) == ["125", "126"], "recent cancellation remains visible beside the next running train")
        expect(project(source: .selected(primary: cancelled, cards: [cancelled]), projectedAt: fetchedAt) == nil, "confirmed cancellation cannot create a widget")
        var second = cancelled
        second.suspension = "origin-stop"
        var third = cancelled
        third.suspension = "destination-stop"
        let blockedWindow = TrainDisplay.displaySchedule(trains: [cancelled, second, third, running], targetTime: "09:41", timeMode: .departure)
        expect(blockedWindow.trains.count == 4 && blockedWindow.recommendedTrain?.trainNo == "126", "a running alternative remains reachable after three cancellation notices")

        var unknown = train(number: "1273", departure: "21:50", arrival: "23:33", delay: 0, status: .unknown)
        var partial = train(number: "157", departure: "21:55", arrival: "23:14", delay: 0, status: .unknown)
        partial.suspension = "partial"
        let next = train(number: "1271", departure: "22:15", arrival: "23:52", delay: 0, status: .unknown)
        let withdrawn = train(number: "129", departure: "--:--", arrival: "23:50", delay: 0, status: .unknown)
        for flag in [nil, "unknown", "future-status"] as [String?] {
            unknown.suspension = flag
            expect(unknown.canBoard, "missing, unknown or future service values cannot establish cancellation")
            for mode in [TimeMode.now, .departure, .arrival, .lastTrain] {
                let display = TrainDisplay.displaySchedule(trains: [cancelled, withdrawn, unknown, partial, next], targetTime: mode == .arrival ? "23:59" : "21:47", timeMode: mode)
                expect(display.trains.map(\.trainNo) == (mode == .arrival ? ["157", "1273", "1271"] : ["1273", "157", "1271"]), "unconfirmed service and absent live data stay visible in every mode")
            }
        }
        let snapshot = project(source: .selected(primary: unknown, cards: [cancelled, unknown, partial]), projectedAt: fetchedAt)
        expect(snapshot?.trainCards?.count == 2, "widget keeps unconfirmed trains and excludes confirmed cancellation")
        expect(project(source: .selected(primary: partial, cards: [partial]), projectedAt: fetchedAt) != nil, "partial flag alone cannot invalidate the selected journey")
    }

    private static func sharesTransferUsingSavedFormat() {
        let first = train(number: "1100", departure: "09:41", arrival: "09:51", delay: 4, status: .delayed)
        let second = train(number: "130", departure: "10:02", arrival: "11:45", delay: 0, status: .onTime)
        var journey = train(number: "1100:1020:130", departure: "09:45", arrival: "11:45", delay: 0, status: .unknown)
        journey.transfer = TrainTransfer(
            first: first, second: second, viaId: "1020", via: "板橋", reach: "09:55", leave: "10:02",
            wait: 7, firstStops: nil, secondStops: nil
        )
        let tomorrow = fetchedAt.addingTimeInterval(86400)
        guard let snapshot = WidgetSnapshotProjection.snapshot(
            source: .selected(primary: journey, cards: [first, journey]),
            origin: origin, destination: destination, meta: freshMeta,
            projectedAt: fetchedAt, fetchedAt: fetchedAt, journeyDate: tomorrow,
            message: .init(template: "", legacyFormatRaw: "arrivalOnly")
        ) else { fatalError("Selected transfers must produce widget content") }
        expect(WidgetSnapshotProjection.storedSnapshot(snapshot, displayedAt: fetchedAt.addingTimeInterval(901)) == nil, "never share expired adjusted legs")
        expect(snapshot.delayMinutes == nil, "journey times already include each leg’s delay")
        expect(snapshot.transferDate == tomorrow, "use the selected service date")
        expect(snapshot.trainIdentifier == snapshot.displayedTrainCards.last?.trainIdentifier, "card and widget should agree")
        expect(!snapshot.trainIdentifier.contains("1020") && !snapshot.shareMessage.contains("1020"), "never expose internal IDs")
        let expected = AppLanguageSetting.current.isZh ? "11:45到新竹" : "Arrive at Hsinchu at 11:45"
        expect(snapshot.shareMessage == expected, "default transfer share only includes arrival and destination")
        expect(snapshot.trainIdentifier.contains("1100") && snapshot.trainIdentifier.contains("130"), "widget shows both legs")
        let custom = ShareMessageTemplate.message(
            template: "{{departureTime}}–{{arrivalTime}} #{{trainNumber}}", legacyFormatRaw: "arrivalOnly",
            train: journey, origin: origin, destination: destination
        )
        expect(custom == "09:45–11:45 #130", "custom sharing uses trip times and the arriving service")
        let decoded = try? JSONDecoder().decode(WidgetSnapshot.self, from: JSONEncoder().encode(snapshot))
        expect(decoded == snapshot, "widget storage preserves transfer information")
    }

    private static func project(
        source: WidgetSnapshotProjection.TrainSource,
        projectedAt: Date
    ) -> WidgetSnapshot? {
        WidgetSnapshotProjection.snapshot(
            source: source,
            origin: origin,
            destination: destination,
            meta: freshMeta,
            projectedAt: projectedAt,
            fetchedAt: fetchedAt,
            message: WidgetSnapshotProjection.MessageSettings(
                template: "{{arrivalTime}} {{destination}}",
                legacyFormatRaw: "arrivalOnly"
            )
        )
    }

    private static let fetchedAt = Date(timeIntervalSince1970: 1_787_616_000)
    private static let origin = Station(
        id: "1000",
        name: "臺北",
        nameEn: "Taipei",
        lat: nil,
        lon: nil
    )
    private static let destination = Station(
        id: "1210",
        name: "新竹",
        nameEn: "Hsinchu",
        lat: nil,
        lon: nil
    )
    private static let delayedTrain = train(
        number: "200",
        departure: "09:10",
        arrival: "10:00",
        delay: 5,
        status: .delayed
    )
    private static let freshMeta = ScheduleMeta(
        scheduleCacheStatus: .hit,
        scheduleSnapshotFetchedAt: nil,
        liveDataStatus: .fresh,
        liveDataFetchedAt: nil,
        liveDataAgeSeconds: 0
    )

    private static func train(
        number: String,
        departure: String,
        arrival: String,
        delay: Int,
        status: TrainStatus
    ) -> TrainInfo {
        TrainInfo(
            trainNo: number,
            trainType: "區間",
            direction: 0,
            originStation: origin.name,
            destinationStation: destination.name,
            departureTime: departure,
            arrivalTime: arrival,
            tripLine: 1,
            price: 177,
            delay: delay,
            status: status
        )
    }

    private static func expect(_ condition: @autoclosure () -> Bool, _ message: String) {
        guard condition() else {
            fatalError(message)
        }
    }
}
