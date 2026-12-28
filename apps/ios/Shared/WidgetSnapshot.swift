import Foundation
import WidgetKit

extension TrainInfo {
    fileprivate var serviceLabel: String {
        "\(TrainDisplay.trainType(trainType)) \(trainNo)"
    }
}

struct WidgetTrainSnapshot: Codable, Equatable {
    let trainIdentifier: String
    let departureTime: String
    let arrivalTime: String
    let delayMinutes: Int?
    let price: String?

    fileprivate init(train: TrainInfo, liveDataIsFresh: Bool) {
        if let transfer = train.transfer {
            trainIdentifier = "\(transfer.first.serviceLabel) → \(transfer.second.serviceLabel)"
            // Each leg has its own delay, already applied to the journey times.
            delayMinutes = nil
        } else {
            trainIdentifier = [train.serviceLabel, TrainDisplay.tripLine(train.tripLine)]
                .compactMap { $0 }
                .joined(separator: " · ")
            delayMinutes = liveDataIsFresh ? max(0, train.delay ?? 0) : nil
        }
        departureTime = train.departureTime
        arrivalTime = train.arrivalTime
        price = TrainDisplay.price(train.price)
    }

    fileprivate init(
        trainIdentifier: String,
        departureTime: String,
        arrivalTime: String,
        delayMinutes: Int?,
        price: String? = nil
    ) {
        self.trainIdentifier = trainIdentifier
        self.departureTime = departureTime
        self.arrivalTime = arrivalTime
        self.delayMinutes = delayMinutes
        self.price = price
    }

    fileprivate func removingLiveStatus() -> WidgetTrainSnapshot {
        WidgetTrainSnapshot(
            trainIdentifier: trainIdentifier,
            departureTime: departureTime,
            arrivalTime: arrivalTime,
            delayMinutes: nil,
            price: price
        )
    }
}

struct WidgetSnapshot: Codable, Equatable {
    let trainIdentifier: String
    let departureTime: String
    let arrivalTime: String
    let originName: String
    let destinationName: String
    let delayMinutes: Int?
    let shareMessage: String
    let updatedAt: Date
    let transferDate: Date?
    let trainCards: [WidgetTrainSnapshot]?
    var expiresAt: Date?
    var scheduledMessage: String?
    var originID: String?
    var destinationID: String?
    var serviceDate: Date?
    var endOfService: Date? {
        guard let serviceDate else { return nil }
        return Formatters.taipeiCalendar.dateInterval(of: .day, for: serviceDate)?.end
    }

    func matches(origin: String, destination: String, date: Date) -> Bool {
        guard let serviceDate else { return false }
        return originID == origin && destinationID == destination &&
            Formatters.taipeiCalendar.isDate(serviceDate, inSameDayAs: date)
    }
    var includesTransfers: Bool?

    fileprivate init(
        trainIdentifier: String,
        departureTime: String,
        arrivalTime: String,
        originName: String,
        destinationName: String,
        delayMinutes: Int?,
        shareMessage: String,
        updatedAt: Date,
        transferDate: Date? = nil,
        trainCards: [WidgetTrainSnapshot]? = nil
    ) {
        self.trainIdentifier = trainIdentifier
        self.departureTime = departureTime
        self.arrivalTime = arrivalTime
        self.originName = originName
        self.destinationName = destinationName
        self.delayMinutes = delayMinutes
        self.shareMessage = shareMessage
        self.updatedAt = updatedAt
        self.transferDate = transferDate
        self.trainCards = trainCards
    }

    var copyURL: URL? {
        var components = URLComponents()
        components.scheme = "ontrack"
        components.host = "copy"
        components.queryItems = [
            URLQueryItem(name: "message", value: shareMessage),
        ]
        if let expiresAt = [expiresAt, endOfService].compactMap({ $0 }).min() {
            components.queryItems?.append(URLQueryItem(name: "expires", value: String(expiresAt.timeIntervalSince1970)))
        }
        return components.url
    }

    var displayedTrainCards: [WidgetTrainSnapshot] {
        if let trainCards, !trainCards.isEmpty {
            return Array(trainCards.prefix(3))
        }

        return [
            WidgetTrainSnapshot(
                trainIdentifier: trainIdentifier,
                departureTime: departureTime,
                arrivalTime: arrivalTime,
                delayMinutes: delayMinutes,
                price: nil
            ),
        ]
    }
}

struct WidgetSnapshotProjection {
    enum TrainSource {
        case selected(primary: TrainInfo, cards: [TrainInfo])
        case recommended(trains: [TrainInfo], targetTime: String, timeMode: TimeMode)
    }

    struct MessageSettings {
        let template: String
        let legacyFormatRaw: String
    }

    static func deadline(meta: ScheduleMeta?, received: Date) -> Date {
        guard let meta else { return .distantPast }
        let remaining = 900 - Double(max(0, meta.liveDataAgeSeconds ?? 0))
        return min(received.addingTimeInterval(remaining), meta.predictionDeadline(received: received))
    }

    static func snapshot(
        source: TrainSource,
        origin: Station,
        destination: Station,
        meta: ScheduleMeta?,
        projectedAt: Date,
        fetchedAt: Date,
        journeyDate: Date? = nil,
        predictionExpiry: Date? = nil,
        message: MessageSettings
    ) -> WidgetSnapshot? {
        let deadline = min(Self.deadline(meta: meta, received: fetchedAt), predictionExpiry ?? .distantFuture)
        let liveDataIsFresh = projectedAt < deadline
        let selection: (primary: TrainInfo, cards: [TrainInfo])?

        switch source {
        case let .selected(primary, cards):
            guard primary.canBoard else { return nil }
            if !liveDataIsFresh, let change = primary.transfer,
               (change.first.delay ?? 0) > 0 || (change.second.delay ?? 0) > 0 { return nil }
            selection = (
                sanitized(primary, liveDataIsFresh: liveDataIsFresh),
                cards.filter { $0.canBoard && (liveDataIsFresh || $0.transfer == nil) }.map { sanitized($0, liveDataIsFresh: liveDataIsFresh) }
            )
        case let .recommended(trains, targetTime, timeMode):
            let usableTrains = trains
                .filter(\.canBoard)
                .map { sanitized($0, liveDataIsFresh: liveDataIsFresh) }
            let display = TrainDisplay.displaySchedule(
                trains: usableTrains,
                targetTime: targetTime,
                timeMode: timeMode
            )
            selection = display.recommendedTrain.map {
                ($0, Array(display.trains.prefix(3)))
            }
        }

        guard let selection else {
            return nil
        }

        let primaryTrain = WidgetTrainSnapshot(
            train: selection.primary,
            liveDataIsFresh: liveDataIsFresh
        )
        let trainCards = selection.cards.prefix(3).map {
            WidgetTrainSnapshot(train: $0, liveDataIsFresh: liveDataIsFresh)
        }

        var snapshot = WidgetSnapshot(
            trainIdentifier: primaryTrain.trainIdentifier,
            departureTime: primaryTrain.departureTime,
            arrivalTime: primaryTrain.arrivalTime,
            originName: origin.displayName,
            destinationName: destination.displayName,
            delayMinutes: primaryTrain.delayMinutes,
            shareMessage: ShareMessageTemplate.message(
                template: message.template,
                legacyFormatRaw: message.legacyFormatRaw,
                train: selection.primary,
                origin: origin,
                destination: destination
            ),
            updatedAt: fetchedAt,
            transferDate: selection.primary.transfer == nil ? nil : (journeyDate ?? fetchedAt),
            trainCards: trainCards
        )
        snapshot.originID = origin.id
        snapshot.destinationID = destination.id
        snapshot.serviceDate = journeyDate ?? fetchedAt
        snapshot.includesTransfers = selection.cards.contains { $0.transfer != nil }
        if liveDataIsFresh {
            snapshot.expiresAt = deadline
            if selection.primary.transfer == nil {
                snapshot.scheduledMessage = ShareMessageTemplate.message(
                    template: message.template, legacyFormatRaw: message.legacyFormatRaw,
                    train: sanitized(selection.primary, liveDataIsFresh: false),
                    origin: origin, destination: destination
                )
            }
        }
        return snapshot
    }

    static func storedSnapshot(_ snapshot: WidgetSnapshot?, displayedAt: Date) -> WidgetSnapshot? {
        guard let snapshot, let day = snapshot.serviceDate,
              Formatters.taipeiCalendar.startOfDay(for: day) >= Formatters.taipeiCalendar.startOfDay(for: displayedAt)
        else { return nil }
        guard let expiry = snapshot.expiresAt, displayedAt >= expiry else { return snapshot }
        // A transfer cannot be reconstructed safely from already adjusted times.
        guard snapshot.transferDate == nil, let message = snapshot.scheduledMessage else { return nil }
        var result = WidgetSnapshot(
            trainIdentifier: snapshot.trainIdentifier,
            departureTime: snapshot.departureTime,
            arrivalTime: snapshot.arrivalTime,
            originName: snapshot.originName,
            destinationName: snapshot.destinationName,
            delayMinutes: nil,
            shareMessage: message,
            updatedAt: snapshot.updatedAt,
            trainCards: snapshot.includesTransfers == true ? nil : snapshot.trainCards?.map { $0.removingLiveStatus() }
        )
        result.originID = snapshot.originID
        result.destinationID = snapshot.destinationID
        result.serviceDate = day
        return result
    }

    private static func sanitized(_ train: TrainInfo, liveDataIsFresh: Bool) -> TrainInfo {
        guard !liveDataIsFresh else { return train }
        var scheduled = train
        scheduled.delay = nil
        scheduled.status = .unknown
        if let change = train.transfer {
            scheduled.transfer = TrainTransfer(
                first: sanitized(change.first, liveDataIsFresh: false),
                second: sanitized(change.second, liveDataIsFresh: false),
                viaId: change.viaId, via: change.via, reach: change.reach, leave: change.leave,
                wait: change.wait, firstStops: change.firstStops, secondStops: change.secondStops
            )
        }
        return scheduled
    }

}

extension WidgetSnapshot {
    static let preview = WidgetSnapshot(
        trainIdentifier: "區間 125 · 山線",
        departureTime: "09:42",
        arrivalTime: "10:58",
        originName: "臺北",
        destinationName: "新竹",
        delayMinutes: 4,
        shareMessage: "10:58 到新竹",
        updatedAt: Date(),
        trainCards: [
            WidgetTrainSnapshot(
                trainIdentifier: "區間快 2005 · 山線",
                departureTime: "09:42",
                arrivalTime: "10:58",
                delayMinutes: 0,
                price: "NT$163"
            ),
            WidgetTrainSnapshot(
                trainIdentifier: "區間 1107 · 山線",
                departureTime: "09:50",
                arrivalTime: "11:33",
                delayMinutes: 2,
                price: "NT$163"
            ),
            WidgetTrainSnapshot(
                trainIdentifier: "區間 2133 · 山線",
                departureTime: "10:02",
                arrivalTime: "11:46",
                delayMinutes: 12,
                price: "NT$163"
            ),
        ]
    )
}

enum WidgetSnapshotStore {
    static let suiteName = "group.dev.hsichen.ontrack"
    static let widgetKind = "OnTrackTrainWidget"
    static let routeCardsWidgetKind = "OnTrackRouteCardsWidget"

    private static let snapshotKey = "ontrack_widget_snapshot"
    private static let widgetKinds = [widgetKind, routeCardsWidgetKind]

    static func load() -> WidgetSnapshot? {
        guard
            let data = UserDefaults(suiteName: suiteName)?.data(forKey: snapshotKey),
            let snapshot = try? JSONDecoder().decode(WidgetSnapshot.self, from: data)
        else {
            return nil
        }

        return snapshot
    }

    static func save(_ snapshot: WidgetSnapshot) {
        saveWithoutReload(snapshot)
        reloadAllTimelines()
    }

    static func saveWithoutReload(_ snapshot: WidgetSnapshot) {
        guard let data = try? JSONEncoder().encode(snapshot) else {
            return
        }

        UserDefaults(suiteName: suiteName)?.set(data, forKey: snapshotKey)
    }

    static func clear(reloadTimelines: Bool = true) {
        UserDefaults(suiteName: suiteName)?.removeObject(forKey: snapshotKey)
        if reloadTimelines { reloadAllTimelines() }
    }

    static func reloadAllTimelines() {
        for kind in widgetKinds {
            WidgetCenter.shared.reloadTimelines(ofKind: kind)
        }
    }
}

enum WidgetAppearanceSetting: String {
    case system
    case light
    case dark
    case sage
    case amethyst
    case ember
}

enum WidgetAppearanceStore {
    private static let appearanceKey = "ontrack_widget_appearance"

    static func load() -> WidgetAppearanceSetting {
        guard
            let rawValue = UserDefaults(suiteName: WidgetSnapshotStore.suiteName)?
                .string(forKey: appearanceKey),
            let setting = WidgetAppearanceSetting(rawValue: rawValue)
        else {
            return .light
        }

        return setting
    }

    static func save(rawValue: String) {
        guard let setting = WidgetAppearanceSetting(rawValue: rawValue),
              let defaults = UserDefaults(suiteName: WidgetSnapshotStore.suiteName),
              defaults.string(forKey: appearanceKey) != setting.rawValue else {
            return
        }

        defaults.set(setting.rawValue, forKey: appearanceKey)
        WidgetSnapshotStore.reloadAllTimelines()
    }
}

struct WidgetRouteContext: Codable, Equatable {
    let originID: String
    let destinationID: String
    let cachedOriginID: String
    let frequentDestinationRecordsData: String
    let legacyDestinationIDs: [String]
    let messageFormatRaw: String
    let messageTemplate: String?
}

enum WidgetRouteContextStore {
    private static let contextKey = "ontrack_widget_route_context"

    static func load() -> WidgetRouteContext? {
        guard
            let data = UserDefaults(suiteName: WidgetSnapshotStore.suiteName)?.data(forKey: contextKey),
            let context = try? JSONDecoder().decode(WidgetRouteContext.self, from: data)
        else {
            return nil
        }

        return context
    }

    static func save(_ context: WidgetRouteContext) {
        guard let data = try? JSONEncoder().encode(context) else {
            return
        }

        UserDefaults(suiteName: WidgetSnapshotStore.suiteName)?.set(data, forKey: contextKey)
    }
}
