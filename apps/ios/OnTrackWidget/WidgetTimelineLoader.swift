import CoreLocation
import Foundation

struct WidgetTimelineResult {
    let entries: [TrainWidgetEntry]
    let refreshAfter: Date
}

enum WidgetTimelineLoader {
    private static let refreshInterval: TimeInterval = 15 * 60
    private static let futureEntryWindow: TimeInterval = 3 * 60 * 60

    static func load(now: Date = Date()) async -> WidgetTimelineResult {
        let fallbackSnapshot = WidgetSnapshotProjection.storedSnapshot(
            WidgetSnapshotStore.load(),
            displayedAt: now
        )
        let refreshAfter = now.addingTimeInterval(refreshInterval)
        // A reload triggered by the app must not immediately overwrite a chosen
        // transfer with a background recommendation from the direct-only feed.
        if let snapshot = fallbackSnapshot, snapshot.transferDate != nil,
           snapshot.updatedAt.addingTimeInterval(refreshInterval) > now {
            return fallbackResult(snapshot: snapshot, now: now)
        }
        guard let context = WidgetRouteContextStore.load() else {
            return fallbackResult(snapshot: fallbackSnapshot, now: now)
        }

        do {
            async let stationsRequest = APIClient.shared.stations()
            async let coordinateRequest = WidgetLocationRequest().fetch()
            let (stations, coordinate) = try await (stationsRequest, coordinateRequest)

            guard
                let route = resolveRoute(
                    stations: stations,
                    coordinate: coordinate,
                    context: context,
                    now: now
                ),
                let response = try await ScheduleAcquisition().load(
                    route: route,
                    date: now,
                    intent: .widget
                )
            else {
                return fallbackResult(snapshot: fallbackSnapshot, now: now)
            }

            let entries = timelineEntries(
                response: response,
                context: context,
                now: now
            )

            guard let firstEntry = entries.first else {
                WidgetSnapshotStore.clear(reloadTimelines: false)
                return fallbackResult(snapshot: nil, now: now)
            }

            if let snapshot = firstEntry.snapshot {
                WidgetSnapshotStore.saveWithoutReload(snapshot)
            }

            return WidgetTimelineResult(entries: entries, refreshAfter: refreshAfter)
        } catch {
            return fallbackResult(snapshot: fallbackSnapshot, now: now)
        }
    }

    private static func resolveRoute(
        stations: [Station],
        coordinate: StationCoordinate?,
        context: WidgetRouteContext?,
        now: Date
    ) -> StationChoice.Route? {
        guard let context else {
            return nil
        }

        return StationChoice(stations: stations).route(
            context: StationChoice.RouteContext(
                originID: context.originID,
                destinationID: context.destinationID,
                cachedOriginID: context.cachedOriginID,
                history: StationChoiceHistory(
                    recordsData: context.frequentDestinationRecordsData,
                    legacyDestinationIDs: context.legacyDestinationIDs
                )
            ),
            coordinate: coordinate,
            now: now
        )
    }

    private static func timelineEntries(
        response: ScheduleResponse,
        context: WidgetRouteContext?,
        now: Date
    ) -> [TrainWidgetEntry] {
        let expiry = WidgetSnapshotProjection.deadline(meta: response.meta, received: now)
        var transitionDates = Set<Date>()
        if expiry > now { transitionDates.insert(expiry) }
        for train in response.trains where train.canBoard {
            guard let adjusted = departureDate(for: train, scheduleDate: response.date) else { continue }
            let scheduled = adjusted.addingTimeInterval(-Double(max(0, train.delay ?? 0)) * 60)
            for departure in [scheduled, adjusted] {
                let transition = departure.addingTimeInterval(60)
                if transition > now && transition <= now.addingTimeInterval(futureEntryWindow) {
                    transitionDates.insert(transition)
                }
            }
        }
        if let midnight = Formatters.taipeiCalendar.dateInterval(of: .day, for: now)?.end {
            transitionDates.insert(midnight)
        }
        var previous: WidgetSnapshot?
        return ([now] + transitionDates.sorted()).compactMap { entryDate in
            let snapshot = Formatters.scheduleDate.string(from: entryDate) == response.date ? WidgetSnapshotProjection.snapshot(
                source: .recommended(
                    trains: response.trains,
                    targetTime: Formatters.displayTime.string(from: entryDate),
                    timeMode: .departure
                ),
                origin: response.origin,
                destination: response.destination,
                meta: response.meta,
                projectedAt: entryDate,
                fetchedAt: now,
                message: WidgetSnapshotProjection.MessageSettings(
                    template: context?.messageTemplate ?? "",
                    legacyFormatRaw: context?.messageFormatRaw ?? "arrivalOnly"
                )
            ) : nil
            guard snapshot != previous else { return nil }
            previous = snapshot

            return TrainWidgetEntry(date: entryDate, snapshot: snapshot)
        }
    }

    private static func departureDate(for train: TrainInfo, scheduleDate: String) -> Date? {
        guard
            let day = Formatters.scheduleDate.date(from: scheduleDate),
            let time = Formatters.displayTime.date(from: train.departureTime)
        else {
            return nil
        }

        let calendar = Formatters.taipeiCalendar
        let dayComponents = calendar.dateComponents([.year, .month, .day], from: day)
        let timeComponents = calendar.dateComponents([.hour, .minute], from: time)
        var components = DateComponents()
        components.year = dayComponents.year
        components.month = dayComponents.month
        components.day = dayComponents.day
        components.hour = timeComponents.hour
        components.minute = timeComponents.minute
        components.timeZone = Formatters.taipeiTimeZone

        return calendar.date(from: components)?.addingTimeInterval(
            TimeInterval(max(0, train.delay ?? 0) * 60)
        )
    }

    private static func fallbackResult(snapshot: WidgetSnapshot?, now: Date) -> WidgetTimelineResult {
        var entries = [TrainWidgetEntry(date: now, snapshot: snapshot)]
        var refresh = now.addingTimeInterval(refreshInterval)
        if let expiry = snapshot?.expiresAt, expiry > now, expiry < (snapshot?.endOfService ?? .distantFuture) {
            entries.append(TrainWidgetEntry(date: expiry, snapshot: WidgetSnapshotProjection.storedSnapshot(snapshot, displayedAt: expiry)))
            refresh = min(refresh, expiry)
        }
        if let end = snapshot?.endOfService, end > now {
            entries.append(TrainWidgetEntry(date: end, snapshot: nil))
            refresh = min(refresh, end)
        }
        return WidgetTimelineResult(entries: entries, refreshAfter: refresh)
    }

}

@MainActor
private final class WidgetLocationRequest: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var continuation: CheckedContinuation<StationCoordinate?, Never>?
    private var timeoutTask: Task<Void, Never>?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    func fetch() async -> StationCoordinate? {
        guard manager.isAuthorizedForWidgetUpdates else {
            return nil
        }

        return await withCheckedContinuation { continuation in
            self.continuation = continuation
            manager.requestLocation()
            timeoutTask = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                self?.finish(with: nil)
            }
        }
    }

    nonisolated func locationManager(
        _ manager: CLLocationManager,
        didUpdateLocations locations: [CLLocation]
    ) {
        guard let coordinate = locations.last?.coordinate else {
            return
        }

        Task { @MainActor [weak self] in
            self?.finish(with: StationCoordinate(
                latitude: coordinate.latitude,
                longitude: coordinate.longitude
            ))
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor [weak self] in
            self?.finish(with: nil)
        }
    }

    private func finish(with coordinate: StationCoordinate?) {
        timeoutTask?.cancel()
        timeoutTask = nil
        continuation?.resume(returning: coordinate)
        continuation = nil
    }
}
