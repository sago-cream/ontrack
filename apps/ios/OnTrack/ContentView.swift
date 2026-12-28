import Combine
import CoreLocation
import SwiftUI
import UIKit

private let scheduleRefreshInterval: TimeInterval = 5 * 60
private let locationRefreshInterval: TimeInterval = 2 * 60
private let manualOriginProtectionInterval: TimeInterval = 10 * 60
private let stationHistoryLimit = 24
private let timePickerMinuteInterval = 10
private let stationPickerAnimation = Animation.snappy(duration: 0.28, extraBounce: 0)
private let supportURL = URL(string: "https://ontrack.hsichen.dev/docs/support")!
private let privacyURL = URL(string: "https://ontrack.hsichen.dev/docs/privacy")!

private enum ActiveSheet: String, Identifiable {
    case timeEditor
    case settings

    var id: String { rawValue }
}

private enum AppIconSetting: String, CaseIterable, Identifiable {
    case primary
    case dark
    case sage
    case amethyst
    case ember

    var id: String { rawValue }

    var alternateIconName: String? {
        switch self {
        case .primary:
            nil
        case .dark:
            "AppIconDark"
        case .sage:
            "AppIconSage"
        case .amethyst:
            "AppIconAmethyst"
        case .ember:
            "AppIconEmber"
        }
    }

    var title: String {
        switch self {
        case .primary:
            AppText.defaultIcon
        case .dark:
            AppText.darkAppearance
        case .sage:
            AppText.sageTheme
        case .amethyst:
            AppText.amethystTheme
        case .ember:
            AppText.emberTheme
        }
    }

    var previewImageName: String {
        switch self {
        case .primary:
            "AppIconPreview"
        case .dark:
            "AppIconDarkPreview"
        case .sage:
            "AppIconSagePreview"
        case .amethyst:
            "AppIconAmethystPreview"
        case .ember:
            "AppIconEmberPreview"
        }
    }

    @MainActor static var current: AppIconSetting {
        let alternateIconName = UIApplication.shared.alternateIconName
        return allCases.first { $0.alternateIconName == alternateIconName } ?? .primary
    }
}

struct ContentView: View {
    @Environment(\.scenePhase) private var scenePhase

    @AppStorage("ontrack_origin_id") private var originId = ""
    @AppStorage("ontrack_destination_id") private var destinationId = ""
    @AppStorage("ontrack_cached_origin_id") private var cachedOriginId = ""
    @AppStorage("ontrack_manual_origin_selected_at") private var manualOriginSelectedAt = 0.0
    @AppStorage("ontrack_frequent_destinations") private var frequentDestinationRecordsData = ""
    @AppStorage("ontrack_recent_destination_ids") private var recentDestinationIDs = ""
    @AppStorage("ontrack_recent_origin_ids") private var recentOriginIDs = ""
    @AppStorage(AppPreferenceKey.language) private var languageCode = AppLanguageSetting.system.rawValue
    @AppStorage(AppPreferenceKey.appearance) private var appearanceRaw = AppAppearanceSetting.current.rawValue
    @AppStorage(AppPreferenceKey.messageFormat) private var messageFormatRaw = "arrivalOnly"
    @AppStorage(AppPreferenceKey.electronicTicketOnly) private var electronicTicketOnly = false
    @AppStorage(AppPreferenceKey.messageTemplate) private var messageTemplate = ""

    @StateObject private var locationService = LocationService()
    @StateObject private var supportPurchaseManager = SupportPurchaseManager()
    @StateObject private var updateAvailabilityManager = UpdateAvailabilityManager()
    @State private var stations: [Station] = []
    @State private var timeSelection = TimeSelection.current()
    @State private var trains: [TrainInfo] = []
    @AppStorage("ontrack_include_transfers") private var includeTransfers = false
    @AppStorage("ontrack_transfer_minutes") private var minimumWait = 5
    @State private var schedule: ScheduleResponse?
    @State private var requestID = UUID()
    @State private var fareRevision = UUID()
    @State private var expandedTrainNo: String?
    @State private var clearedSelection = false
    private var isZh: Bool { AppLanguageSetting.current.isZh }
    @State private var selectedTrain: TrainInfo?
    @State private var isLoadingStations = true
    @State private var isLoadingSchedule = false
    @State private var hasResolvedFirstSchedule = false
    @State private var isRefreshingLive = false
    @State private var predictionExpiry: Date?
    @State private var widgetScheduleMeta: ScheduleMeta?
    @State private var widgetScheduleFetchedAt: Date?
    @State private var errorMessage: String?
    @State private var stationPicker: StationPickerRole?
    @State private var locatedOriginId = ""
    @State private var destinationSource: DestinationSelectionSource = .cached
    @State private var activeSheet: ActiveSheet?

    private let scheduleRefreshTimer = Timer.publish(
        every: scheduleRefreshInterval,
        on: .main,
        in: .common
    ).autoconnect()

    private let locationRefreshTimer = Timer.publish(
        every: locationRefreshInterval,
        on: .main,
        in: .common
    ).autoconnect()

    private var stationMap: [String: Station] {
        Dictionary(stations.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    }

    private var stationChoice: StationChoice {
        StationChoice(stations: stations)
    }

    private var stationChoiceHistory: StationChoiceHistory {
        StationChoiceHistory(
            recordsData: frequentDestinationRecordsData,
            legacyDestinationIDs: legacyRecentDestinationIDs
        )
    }

    private var originStation: Station? {
        stationMap[originId]
    }

    private var destinationStation: Station? {
        stationMap[destinationId]
    }

    private var algorithmicDestinationStations: [Station] {
        stationChoice.destinationRecommendations(
            originID: originId,
            history: stationChoiceHistory
        )
    }

    private var destinationHistoryStations: [Station] {
        stationChoice.destinationHistory(stationChoiceHistory)
    }

    private var algorithmicOriginStations: [Station] {
        guard let coordinate = locationService.coordinate else {
            return []
        }

        return stationChoice.nearbyStations(to: coordinate)
    }

    private var originHistoryStations: [Station] {
        recentOriginIDs
            .split(separator: ",")
            .map(String.init)
            .compactMap { stationMap[$0] }
    }

    private var legacyRecentDestinationIDs: [String] {
        recentDestinationIDs
            .split(separator: ",")
            .map(String.init)
    }

    private var canLoadSchedule: Bool {
        originStation != nil && destinationStation != nil
    }

    private var awaitingFirstSchedule: Bool {
        guard !hasResolvedFirstSchedule else { return false }
        if isLoadingStations {
            return !destinationId.isEmpty && (!originId.isEmpty || !cachedOriginId.isEmpty)
        }
        return canLoadSchedule
    }

    private var shareMessage: String? {
        guard let selectedTrain, selectedTrain.canBoard, let destinationStation else {
            return nil
        }

        return ShareMessageTemplate.message(
            template: messageTemplate,
            legacyFormatRaw: messageFormatRaw,
            train: selectedTrain,
            origin: originStation,
            destination: destinationStation
        )
    }

    private var scheduleTaskID: String {
        [
            originId,
            destinationId,
            canLoadSchedule ? "ready" : "waiting",
            includeTransfers ? "transfer" : "direct",
            timeSelection.mode.rawValue,
            Formatters.scheduleDate.string(from: timeSelection.date),
            Formatters.displayTime.string(from: timeSelection.date),
        ].joined(separator: "-")
    }

    private var timeEditorDateRange: ClosedRange<Date> {
        let calendar = Formatters.taipeiCalendar
        let today = calendar.startOfDay(for: Date())
        let maxDate = calendar.date(
            byAdding: .day,
            value: TimeSelection.futureDayLimit + 1,
            to: today
        ) ?? today

        return today...maxDate.addingTimeInterval(-1)
    }

#if DEBUG
    private var isShowcaseMode: Bool {
        APIClient.transferScenario != nil || ProcessInfo.processInfo.environment["ONTRACK_SHOWCASE_DATA"] == "1"
            || ProcessInfo.processInfo.arguments.contains("--showcase-data")
    }

    private var opensSettingsScreenshot: Bool {
        let target = ProcessInfo.processInfo.environment["ONTRACK_SCREENSHOT_TARGET"]
        return target == "support"
            || target == "update"
            || ProcessInfo.processInfo.arguments.contains("--screenshot-support")
            || ProcessInfo.processInfo.arguments.contains("--screenshot-update")
    }
#endif

    var body: some View {
        NavigationStack {
            ZStack {
                OnTrackTheme.background
                    .ignoresSafeArea()

                VStack(spacing: OnTrackTheme.space2) {
                    GeometryReader { proxy in
                        ScrollView {
                            VStack(alignment: .leading, spacing: OnTrackTheme.space4) {
                                HStack(spacing: OnTrackTheme.space2) {
                                    IconPlainButton(
                                        systemName: "arrow.clockwise",
                                        isLoading: isRefreshingLive,
                                        action: refreshLiveSchedule
                                    )
                                    .disabled(!canLoadSchedule || isLoadingSchedule || isRefreshingLive)
                                    .accessibilityLabel(AppText.refreshLiveStatus)

                                    TimeSelectorView(
                                        selection: $timeSelection,
                                        onEdit: presentTimeEditor
                                    )
                                        .frame(maxWidth: .infinity)

                                    IconPlainButton(
                                        systemName: "gearshape",
                                        showsIndicator: updateAvailabilityManager.isUpdateAvailable,
                                        action: presentSettings
                                    )
                                    .accessibilityLabel(
                                        updateAvailabilityManager.isUpdateAvailable
                                            ? AppText.settingsUpdateAvailable
                                            : AppText.settings
                                    )
                                }
                                .padding(.horizontal, OnTrackTheme.space2)

                                RouteSelectorView(
                                    origin: originStation,
                                    destination: destinationStation,
                                    isLoading: isLoadingStations,
                                    locationAuthorizationStatus: locationService.authorizationStatus,
                                    isLocationRequesting: locationService.isRequesting,
                                    locatedOriginId: locatedOriginId,
                                    originGlyphColor: OnTrackTheme.routeDot(for: appearanceSetting),
                                    destinationGlyphColor: OnTrackTheme.routeFlag(for: appearanceSetting),
                                    onPickOrigin: { openStationPicker(.origin) },
                                    onPickDestination: { openStationPicker(.destination) },
                                    onRequestLocationAccess: promptForAutoDetectedOrigin,
                                    onSwap: swapStations
                                )
                                if stationPicker == nil && (canLoadSchedule || awaitingFirstSchedule) {
                                    journeyList
                                        .frame(maxHeight: .infinity, alignment: .bottom)
                                }
                            }
                            // Keep the controls at the top even before the bottom-aligned list exists.
                            .frame(
                                maxWidth: OnTrackTheme.contentMaxWidth,
                                minHeight: max(0, proxy.size.height - OnTrackTheme.space4),
                                alignment: .top
                            )
                            .padding(.horizontal, OnTrackTheme.space5)
                            .padding(.top, OnTrackTheme.space3)
                            .frame(maxWidth: .infinity)
                            .background(Color.clear.contentShape(Rectangle()).onTapGesture(perform: deselect))
                        }
                        .scrollIndicators(.hidden)
                    }
                    if stationPicker == nil {
                        TrainBoardingPanel(
                            message: shareMessage,
                            selectedTrain: selectedTrain,
                            isLoading: awaitingFirstSchedule || (isLoadingSchedule && trains.isEmpty),
                            canLoadSchedule: canLoadSchedule
                        )
                        .padding(.bottom, OnTrackTheme.space3)
                    }
                }

                if let stationPicker {
                    StationSearchView(
                        title: stationPicker.title,
                        stations: stations,
                        selectedStation: stationPicker == .origin ? originStation : destinationStation,
                        algorithmicStations: stationPicker == .origin
                            ? algorithmicOriginStations
                            : algorithmicDestinationStations,
                        historyStations: stationPicker == .origin
                            ? originHistoryStations
                            : destinationHistoryStations,
                        onDismiss: dismissStationPicker
                    ) { station in
                        select(station: station, for: stationPicker)
                        dismissStationPicker()
                    }
                    .zIndex(1)
                    .transition(.asymmetric(
                        insertion: .move(edge: .bottom),
                        removal: .move(edge: .bottom)
                    ))
                }
            }
            // Theme colors are read from preferences throughout the view tree. Give
            // descendants a new identity so SwiftUI cannot reuse colors from the
            // previously selected palette.
            .id(appearanceRaw)
            .toolbar(.hidden, for: .navigationBar)
            .task {
                await loadStations()
            }
            .task {
                await supportPurchaseManager.start()
            }
            .task {
                await updateAvailabilityManager.checkIfNeeded()
            }
            .onAppear {
#if DEBUG
                guard !isShowcaseMode else {
                    return
                }
#endif
                WidgetAppearanceStore.save(rawValue: appearanceRaw)
                refreshAutoDetectedOrigin()
            }
            .onChange(of: appearanceRaw) { _, rawValue in
                WidgetAppearanceStore.save(rawValue: rawValue)
            }
            .task(id: scheduleTaskID) {
                trains = []
                schedule = nil
                predictionExpiry = nil
                fareRevision = UUID()
                selectedTrain = nil
                clearedSelection = false
                expandedTrainNo = nil
                await loadSchedule()
            }
            .task(id: predictionExpiry) {
                guard let deadline = predictionExpiry else { return }
                do {
                    try await Task.sleep(for: .seconds(max(0, deadline.timeIntervalSinceNow)))
                    guard !Task.isCancelled, predictionExpiry == deadline else { return }
                    applyTrainFilter()
                } catch { return }
            }
            .task(id: fareRevision) { await fillTransferFares() }
            .onReceive(scheduleRefreshTimer) { _ in
                guard !isLoadingSchedule else { return }
                Task {
                    await loadSchedule()
                }
            }
            .onReceive(locationRefreshTimer) { _ in
                guard scenePhase == .active else {
                    return
                }

                refreshAutoDetectedOrigin()
            }
            .onChange(of: scenePhase) { _, phase in
                guard phase == .active else {
                    return
                }

                if let predictionExpiry, predictionExpiry <= Date() { applyTrainFilter() }
                refreshAutoDetectedOrigin()
                Task {
                    await updateAvailabilityManager.checkIfNeeded()
                }
            }
            .onChange(of: locationService.coordinate) { _, coordinate in
                guard let coordinate else {
                    return
                }

                selectNearestOrigin(to: coordinate)
            }
            .onChange(of: locationService.locationErrorID) { _, errorID in
                guard errorID != nil else {
                    return
                }

                fallbackToCachedOrigin()
            }
            .onChange(of: minimumWait) { applyTrainFilter(reset: true) }
            .onChange(of: electronicTicketOnly) {
                applyTrainFilter(reset: true)
            }
            .alert("OnTrack", isPresented: hasError) {
                Button("OK", role: .cancel) {
                    errorMessage = nil
                }
            } message: {
                Text(errorMessage ?? "")
            }
            .sheet(item: $activeSheet) { sheet in
                sheetContent(sheet)
            }
        }
        .tint(OnTrackTheme.primary)
        .preferredColorScheme(appearanceSetting.preferredColorScheme)
    }

    @ViewBuilder
    private func sheetContent(_ sheet: ActiveSheet) -> some View {
        switch sheet {
        case .timeEditor:
            TimeEditorSheet(
                selection: $timeSelection,
                dateRange: timeEditorDateRange
            )

        case .settings:
            SettingsSheet(
                appearanceRaw: $appearanceRaw,
                messageFormatRaw: $messageFormatRaw,
                electronicTicketOnly: $electronicTicketOnly,
                minimumWait: $minimumWait,
                messageTemplate: $messageTemplate,
                originName: originStation?.displayName,
                destinationName: destinationStation?.displayName,
                purchaseManager: supportPurchaseManager,
                updateAvailabilityManager: updateAvailabilityManager
            )
            .id(appearanceRaw)
        }
    }

    private var appearanceSetting: AppAppearanceSetting {
        AppAppearanceSetting(rawValue: appearanceRaw) ?? AppAppearanceSetting.current
    }

    private var hasError: Binding<Bool> {
        Binding(
            get: { errorMessage != nil },
            set: { if !$0 { errorMessage = nil } }
        )
    }

    private func openStationPicker(_ role: StationPickerRole) {
        activeSheet = nil

        withAnimation(stationPickerAnimation) {
            stationPicker = role
        }
    }

    private func dismissStationPicker() {
        withAnimation(stationPickerAnimation) {
            stationPicker = nil
        }
    }

    private func presentTimeEditor() {
        presentModalSheet(.timeEditor)
    }

    private func presentSettings() {
        presentModalSheet(.settings)
    }

    private func presentModalSheet(_ sheet: ActiveSheet) {
        activeSheet = sheet
    }

    private func loadStations() async {
        guard stations.isEmpty else {
            return
        }

        isLoadingStations = true
        defer { isLoadingStations = false }

        do {
            let loadedStations = try await APIClient.shared.stations()
            stations = loadedStations

#if DEBUG
            if isShowcaseMode {
                applyShowcaseState()
                return
            }
#endif

            resolveInitialStations(loadedStations)
            refreshAutoDetectedOrigin()
        } catch is CancellationError {
            return
        } catch {
            errorMessage = error.localizedDescription
        }
    }

#if DEBUG
    private func applyShowcaseState() {
        setOrigin("1000", source: .geo)
        destinationId = APIClient.transferScenario == nil ? "1210" : "3300"
        if APIClient.transferScenario != nil {
            includeTransfers = true
            minimumWait = 5
        }
        destinationSource = .cached
        if APIClient.transferScenario == nil || !ProcessInfo.processInfo.arguments.contains("-ontrack_language") {
            languageCode = AppLanguageSetting.zhTW.rawValue
        }
        if APIClient.transferScenario == nil || !ProcessInfo.processInfo.arguments.contains("-ontrack_appearance") {
            appearanceRaw = AppAppearanceSetting.light.rawValue
        }
        activeSheet = opensSettingsScreenshot ? .settings : nil

        var components = Formatters.taipeiCalendar.dateComponents(
            [.year, .month, .day],
            from: Date()
        )
        components.hour = 9
        components.minute = 41
        components.second = 0

        if let showcaseDate = Formatters.taipeiCalendar.date(from: components) {
            timeSelection = TimeSelection(mode: .departure, date: showcaseDate)
        }
    }
#endif

    private var journeyList: some View {
        VStack(alignment: .leading, spacing: OnTrackTheme.space2) {
            HStack {
                panelSectionHeader(includeTransfers ? (isZh ? "選擇行程" : "Routes") : AppText.selectTrain)
                Spacer()
                let label = isZh ? "包含轉乘" : "Include transfers"
                Button { includeTransfers.toggle() } label: {
                    HStack(spacing: OnTrackTheme.space2) {
                        Text(label)
                        Toggle(label, isOn: .constant(includeTransfers))
                            .labelsHidden()
                            .tint(OnTrackTheme.switchTint)
                            .allowsHitTesting(false)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityRepresentation { Toggle(label, isOn: $includeTransfers) }
            }
            .font(OnTrackFont.metadata)
            .foregroundStyle(OnTrackTheme.dimText)
            // The first result may be an expanded transfer. Reveal the switch
            // at its final position, never above a provisional three-row list.
            .opacity(awaitingFirstSchedule ? 0 : 1)
            .allowsHitTesting(!awaitingFirstSchedule)
            .accessibilityHidden(awaitingFirstSchedule)
            let incomplete = includeTransfers && schedule?.connections?.failed == true
            if incomplete {
                Text(isZh ? "部分轉乘資訊暫時無法取得，請稍後再試。" : "Some transfers are unavailable. Try again later.")
                    .font(OnTrackFont.metadata)
                    .foregroundStyle(OnTrackTheme.dimText)
            }
            if !incomplete || !trains.isEmpty {
                TrainListView(
                    trains: trains, selectedTrain: selectedTrain, isLoading: isLoadingSchedule || awaitingFirstSchedule,
                    canLoadSchedule: canLoadSchedule, usePlainEmptyState: true,
                    onSelect: selectTrain, expandedTrainNo: expandedTrainNo,
                    stationNames: stationMap.mapValues(\.displayName)
                )
            }
        }
        .padding(.vertical, 1)
    }

    private func loadSchedule(refreshLive: Bool = false) async {
        let current = timeSelection.rolledForward(at: Date())
        if current != timeSelection {
            timeSelection = current
            return // The changed scheduleTaskID starts the corrected request.
        }
        let id = UUID()
        requestID = id
        let key = scheduleTaskID
        isRefreshingLive = refreshLive
        guard canLoadSchedule, let originStation, let destinationStation else {
            isLoadingSchedule = false
            return
        }
        isLoadingSchedule = true
        defer {
            if requestID == id {
                if !Task.isCancelled && key == scheduleTaskID {
                    hasResolvedFirstSchedule = true
                }
                isLoadingSchedule = false
                isRefreshingLive = false
            }
        }
        do {
            let response = try await ScheduleAcquisition(includeTransfers: includeTransfers).load(
                route: StationChoice.Route(origin: originStation, destination: destinationStation),
                date: timeSelection.scheduleDate, intent: .foreground(refreshLive: refreshLive)
            )
            guard !Task.isCancelled, requestID == id, key == scheduleTaskID else { return }
            guard let response, response.origin.id == originId, response.destination.id == destinationId,
                  response.date == Formatters.scheduleDate.string(from: timeSelection.scheduleDate) else {
                clearSchedule()
                return
            }
            let received = Date()
            if includeTransfers && response.connections == nil && APIClient.transferScenario == nil {
                let fallback = await ScheduleAcquisition().withLegacyConnections(
                    response, stations: stations, date: timeSelection.scheduleDate
                )
                guard !Task.isCancelled, requestID == id, key == scheduleTaskID else { return }
                schedule = fallback
            } else {
                schedule = response
            }
            widgetScheduleMeta = response.meta
            widgetScheduleFetchedAt = received
            applyTrainFilter()
        } catch {
            guard !Task.isCancelled, requestID == id, key == scheduleTaskID else { return }
            clearSchedule()
            errorMessage = error.localizedDescription
        }
    }

    private func clearSchedule() {
        schedule = nil
        trains = []
        selectedTrain = nil
        expandedTrainNo = nil
        predictionExpiry = nil
        widgetScheduleMeta = nil
        widgetScheduleFetchedAt = nil
        if WidgetSnapshotStore.load()?.matches(
            origin: originId, destination: destinationId, date: timeSelection.scheduleDate
        ) != true {
            WidgetSnapshotStore.clear()
        }
    }

    private func applyTrainFilter(reset: Bool = false) {
        guard let source = self.schedule, let received = widgetScheduleFetchedAt else { return }
        let now = Date()
        let schedule = source.projected(received: received, at: now)
        predictionExpiry = source.nextPredictionExpiry(received: received, after: now)
        let display = TrainDisplay.journeys(
            schedule: schedule, stations: stations, targetTime: timeSelection.scheduleTime,
            timeMode: timeSelection.mode, electronicTicketOnly: electronicTicketOnly,
            minimumWait: includeTransfers ? minimumWait : 0
        )
        trains = display.trains
        fareRevision = UUID()
        if reset { clearedSelection = false }
        guard !clearedSelection else { return }
        let previous = reset ? nil : selectedTrain?.id
        selectedTrain = trains.first { $0.id == previous && $0.canBoard } ?? display.recommendedTrain
        if previous != selectedTrain?.id || reset {
            expandedTrainNo = selectedTrain?.transfer == nil ? nil : selectedTrain?.id
        }
        if let selectedTrain {
            persistWidgetSnapshot(for: selectedTrain)
        } else {
            WidgetSnapshotStore.clear()
        }
    }

    private func fillTransferFares() async {
        guard !electronicTicketOnly, schedule?.connections?.limited != true, let originStation, let destinationStation else { return }
        let revision = fareRevision
        let date = timeSelection.scheduleDate
        var visited = Set<String>()
        for train in trains where train.price == nil {
            guard let change = train.transfer, let via = stationMap[change.viaId],
                  visited.insert(via.id).inserted else { continue }
            do {
                async let first = ScheduleAcquisition().load(route: .init(origin: originStation, destination: via), date: date, intent: .foreground(refreshLive: false))
                async let second = ScheduleAcquisition().load(route: .init(origin: via, destination: destinationStation), date: date, intent: .foreground(refreshLive: false))
                let pair = try await (first, second)
                guard !Task.isCancelled, revision == fareRevision, originId == originStation.id, destinationId == destinationStation.id else { return }
                guard let a = pair.0, let b = pair.1, a.origin.id == originStation.id,
                      b.destination.id == destinationStation.id, a.date == schedule?.date else { continue }
                trains = trains.map { TrainDisplay.pricedTransfer($0, firstSchedule: a, secondSchedule: b) }
                if let selected = selectedTrain?.id { selectedTrain = trains.first { $0.id == selected } }
            } catch {
                if Task.isCancelled { return }
                // A missing fare must not hide a usable connection.
            }
        }
    }

    private func refreshLiveSchedule() {
        guard canLoadSchedule, !isLoadingSchedule, !isRefreshingLive else {
            return
        }

        Task {
            await loadSchedule(refreshLive: true)
        }
    }

    private func selectTrain(_ train: TrainInfo) {
        if let predictionExpiry, predictionExpiry <= Date() {
            applyTrainFilter()
            return
        }
        guard train.canBoard else { return }
        if train.transfer != nil && train.id == selectedTrain?.id {
            expandedTrainNo = expandedTrainNo == train.id ? nil : train.id
            return
        }
        clearedSelection = false
        expandedTrainNo = train.transfer == nil ? nil : train.id
        selectedTrain = train
        persistWidgetSnapshot(for: train)
    }

    private func deselect() {
        clearedSelection = true
        selectedTrain = nil
        expandedTrainNo = nil
    }

    private func persistWidgetSnapshot(for train: TrainInfo) {
        guard train.canBoard else { WidgetSnapshotStore.clear(); return }
        guard let originStation, let destinationStation else {
            return
        }

        WidgetRouteContextStore.save(WidgetRouteContext(
            originID: originStation.id,
            destinationID: destinationStation.id,
            cachedOriginID: cachedOriginId,
            frequentDestinationRecordsData: frequentDestinationRecordsData,
            legacyDestinationIDs: legacyRecentDestinationIDs,
            messageFormatRaw: messageFormatRaw,
            messageTemplate: messageTemplate
        ))

        let projectedAt = Date()
        guard let snapshot = WidgetSnapshotProjection.snapshot(
            source: .selected(primary: train, cards: Array(trains.prefix(3))),
            origin: originStation,
            destination: destinationStation,
            meta: widgetScheduleMeta,
            projectedAt: projectedAt,
            fetchedAt: widgetScheduleFetchedAt ?? projectedAt,
            journeyDate: timeSelection.scheduleDate,
            predictionExpiry: predictionExpiry,
            message: WidgetSnapshotProjection.MessageSettings(
                template: messageTemplate,
                legacyFormatRaw: messageFormatRaw
            )
        ) else {
            WidgetSnapshotStore.clear()
            return
        }

        WidgetSnapshotStore.save(snapshot)
    }

    private func select(station: Station, for role: StationPickerRole) {
        switch role {
        case .origin:
            setOrigin(station.id, source: .manual, selectedAt: Date())
            autoFillDestinationIfNeeded()
        case .destination:
            destinationId = station.id
            destinationSource = .manual
            rememberDestination(station.id)
        }
    }

    private func swapStations() {
        guard !originId.isEmpty, !destinationId.isEmpty else {
            return
        }

        let currentOriginId = originId
        let currentDestinationId = destinationId

        setOrigin(currentDestinationId, source: .manual, selectedAt: Date())
        destinationId = currentOriginId
        destinationSource = .manual
        rememberDestination(currentOriginId)
    }

    private func resolveInitialStations(_ loadedStations: [Station]) {
        if originId.isEmpty, isKnownStation(cachedOriginId, in: loadedStations) {
            setOrigin(resolvePreferredStationId(cachedOriginId, in: loadedStations), source: .cached)
        }

        if originId.isEmpty {
            setOrigin(
                StationChoice(stations: loadedStations).defaultOrigin?.id ?? "",
                source: .manual
            )
        }

        autoFillDestinationIfNeeded(in: loadedStations)
    }

    private func promptForAutoDetectedOrigin() {
        manualOriginSelectedAt = 0

        if locationService.authorizationStatus == .denied,
           let settingsURL = URL(string: UIApplication.openSettingsURLString) {
            UIApplication.shared.open(settingsURL)
            return
        }

        locationService.requestLocation()
    }

    private func refreshAutoDetectedOrigin() {
#if DEBUG
        if isShowcaseMode { return }
#endif
        requestAutoDetectedOrigin(allowPermissionPrompt: false)
    }

    private func requestAutoDetectedOrigin(allowPermissionPrompt: Bool) {
        guard !stations.isEmpty, !isManualOriginProtected else {
            return
        }

        let status = locationService.authorizationStatus
        guard status == .authorizedAlways || status == .authorizedWhenInUse || (allowPermissionPrompt && status == .notDetermined) else {
            return
        }

        locationService.requestLocation()
    }

    private func selectNearestOrigin(to coordinate: StationCoordinate) {
        guard !stations.isEmpty else {
            return
        }

        let nearestStation = stationChoice.nearbyStations(to: coordinate).first

        guard let nearestStation else {
            fallbackToCachedOrigin()
            return
        }

        let preferredStationId = resolvePreferredStationId(nearestStation.id)
        locatedOriginId = preferredStationId

        guard !isManualOriginProtected else {
            return
        }

        setOrigin(preferredStationId, source: .geo)
        autoFillDestinationIfNeeded()
    }

    private func fallbackToCachedOrigin() {
        guard !isManualOriginProtected, isKnownStation(cachedOriginId, in: stations) else {
            return
        }

        setOrigin(resolvePreferredStationId(cachedOriginId), source: .cached)
    }

    private func setOrigin(_ id: String, source: OriginSelectionSource, selectedAt: Date? = nil) {
        guard !id.isEmpty else {
            originId = ""
            return
        }

        originId = id
        cachedOriginId = id

        if let selectedAt, source == .manual {
            manualOriginSelectedAt = selectedAt.timeIntervalSince1970
        } else if source != .manual {
            manualOriginSelectedAt = 0
        }

        if source == .geo || (source == .manual && selectedAt != nil) {
            rememberOrigin(id)
        }
    }

    private func autoFillDestinationIfNeeded(in candidateStations: [Station]? = nil) {
        let availableStations = candidateStations ?? stations
        guard !originId.isEmpty, !availableStations.isEmpty else {
            return
        }

        let hasKnownDestination = !destinationId.isEmpty && availableStations.contains { $0.id == destinationId }
        let shouldAutoFillDestination = destinationId.isEmpty
            || destinationId == originId
            || !hasKnownDestination
            || destinationSource == .auto

        guard shouldAutoFillDestination else {
            return
        }

        let autoFillDestinationId = StationChoice(stations: availableStations)
            .autoFilledDestination(
                originID: originId,
                history: stationChoiceHistory
            )?
            .id ?? ""

        guard !autoFillDestinationId.isEmpty else {
            destinationId = ""
            return
        }

        destinationId = autoFillDestinationId
        destinationSource = .auto
    }

    private func resolvePreferredStationId(_ stationId: String, in candidateStations: [Station]? = nil) -> String {
        StationChoice(stations: candidateStations ?? stations).preferredStation(id: stationId)?.id
            ?? stationId
    }

    private func isKnownStation(_ id: String, in stations: [Station]) -> Bool {
        !id.isEmpty && stations.contains { $0.id == id }
    }

    private var isManualOriginProtected: Bool {
        guard manualOriginSelectedAt > 0 else {
            return false
        }

        return Date().timeIntervalSince1970 - manualOriginSelectedAt < manualOriginProtectionInterval
    }

    private func rememberDestination(_ id: String) {
        guard !originId.isEmpty else {
            return
        }

        frequentDestinationRecordsData = stationChoice.recordingDestination(
            id,
            from: originId,
            history: stationChoiceHistory
        ).recordsData
        recentDestinationIDs = ""
    }

    private func rememberOrigin(_ id: String) {
        var stationIDs = recentOriginIDs
            .split(separator: ",")
            .map(String.init)
            .filter { $0 != id }
        stationIDs.insert(id, at: 0)
        recentOriginIDs = stationIDs.prefix(stationHistoryLimit).joined(separator: ",")
    }
}

private enum OriginSelectionSource {
    case manual
    case cached
    case geo
}

private enum DestinationSelectionSource {
    case manual
    case cached
    case auto
}

@MainActor
private final class LocationService: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published var coordinate: StationCoordinate?
    @Published var locationErrorID: UUID?
    @Published var authorizationStatus: CLAuthorizationStatus = .notDetermined
    @Published private(set) var isRequesting = false

    private let manager = CLLocationManager()

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
        authorizationStatus = manager.authorizationStatus
    }

    func requestLocation() {
        locationErrorID = nil
        coordinate = nil
        authorizationStatus = manager.authorizationStatus

        switch manager.authorizationStatus {
        case .notDetermined:
            isRequesting = true
            manager.requestWhenInUseAuthorization()
        case .authorizedAlways, .authorizedWhenInUse:
            isRequesting = true
            manager.requestLocation()
        case .denied, .restricted:
            isRequesting = false
            locationErrorID = UUID()
        @unknown default:
            isRequesting = false
            locationErrorID = UUID()
        }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let status = manager.authorizationStatus

        Task { @MainActor [weak self] in
            guard let self else {
                return
            }

            authorizationStatus = status

            switch status {
            case .authorizedAlways, .authorizedWhenInUse:
                isRequesting = true
                self.manager.requestLocation()
            case .denied, .restricted:
                isRequesting = false
                locationErrorID = UUID()
            case .notDetermined:
                break
            @unknown default:
                locationErrorID = UUID()
            }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let location = locations.last else {
            return
        }

        let updatedCoordinate = StationCoordinate(
            latitude: location.coordinate.latitude,
            longitude: location.coordinate.longitude
        )

        Task { @MainActor [weak self] in
            self?.isRequesting = false
            self?.coordinate = updatedCoordinate
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor [weak self] in
            self?.isRequesting = false
            self?.locationErrorID = UUID()
        }
    }
}

private enum StationPickerRole: String, Identifiable {
    case origin
    case destination

    var id: String { rawValue }

    var title: String {
        switch self {
        case .origin:
            AppText.selectOrigin
        case .destination:
            AppText.selectDestination
        }
    }

}

private struct TimeSelectorView: View {
    @Binding var selection: TimeSelection
    let onEdit: () -> Void

    private let syncTimer = Timer.publish(every: 30, on: .main, in: .common).autoconnect()

    private var title: String {
        switch selection.mode {
        case .now:
            AppText.leaveNow
        case .departure, .arrival:
            "\(selection.mode.title) \(Formatters.displayTime.string(from: selection.date))"
        case .lastTrain:
            "\(selection.mode.title) \(Formatters.scheduleDate.string(from: selection.date))"
        }
    }

    var body: some View {
        Button(action: onEdit) {
            HStack(spacing: OnTrackTheme.space2) {
                Text(title)
                    .font(OnTrackFont.control)
                    .foregroundStyle(OnTrackTheme.text)

                Image(systemName: "chevron.down")
                    .font(OnTrackFont.chevron)
                    .foregroundStyle(OnTrackTheme.dimText)
            }
            .padding(.horizontal, OnTrackTheme.space4)
            .frame(minHeight: OnTrackTheme.iconButtonSize)
            .onTrackPanelSurface(cornerRadius: OnTrackTheme.radiusControl, castsShadow: false)
        }
        .buttonStyle(OnTrackPressButtonStyle())
        .onAppear {
            syncNowIfNeeded()
        }
        .onReceive(syncTimer) { _ in
            syncNowIfNeeded()
        }
    }

    private func syncNowIfNeeded() {
        let next = selection.mode == .now ? TimeSelection.current() : selection.rolledForward(at: Date())
        if selection != next { selection = next }
    }
}

private struct TimeEditorSheet: View {
    private static let pickerHeight: CGFloat = 216

    private static var footerButtonHeight: CGFloat {
        OnTrackTheme.controlHeight
    }

    private static var detentHeight: CGFloat {
        OnTrackTheme.space5
            + OnTrackTheme.controlHeight
            + OnTrackTheme.space3
            + pickerHeight
            + footerButtonHeight
    }

    @Binding var selection: TimeSelection
    let dateRange: ClosedRange<Date>

    @Environment(\.dismiss) private var dismiss
    @State private var draft: TimeSelection

    private var modeSelection: Binding<TimeMode> {
        Binding(
            get: {
                switch draft.mode {
                case .arrival:
                    .arrival
                case .lastTrain:
                    .lastTrain
                case .now, .departure:
                    .departure
                }
            },
            set: { mode in
                draft.mode = mode
                if mode == .lastTrain {
                    draft.date = Self.lastTrainDate(for: draft.date)
                }
            }
        )
    }

    private var isNowSelected: Bool {
        draft.mode == .now
    }

    private var isLastTrainSelected: Bool {
        draft.mode == .lastTrain
    }

    private static func lastTrainDate(for date: Date) -> Date {
        let calendar = Formatters.taipeiCalendar
        return calendar.date(
            bySettingHour: TimeSelection.lastTrainHour,
            minute: TimeSelection.lastTrainMinute,
            second: 0,
            of: date
        ) ?? date
    }

    private var selectedTime: Binding<Date> {
        Binding(
            get: { draft.date },
            set: { date in
                if draft.mode == .lastTrain {
                    draft.date = Self.lastTrainDate(for: date)
                    return
                }

                if draft.mode == .now {
                    draft.mode = .departure
                }

                draft.date = date
            }
        )
    }

    init(selection: Binding<TimeSelection>, dateRange: ClosedRange<Date>) {
        self._selection = selection
        self.dateRange = dateRange

        var initialDraft = selection.wrappedValue
        if initialDraft.mode == .lastTrain {
            initialDraft.date = Self.lastTrainDate(for: initialDraft.date)
        }
        self._draft = State(initialValue: initialDraft)
    }

    var body: some View {
        GeometryReader { proxy in
            content(
                availableWidth: proxy.size.width,
                bottomSafeAreaInset: max(0, proxy.safeAreaInsets.bottom)
            )
            .frame(width: proxy.size.width, height: proxy.size.height, alignment: .top)
        }
        .presentationDetents([.height(Self.detentHeight)])
        .presentationDragIndicator(.automatic)
        .presentationBackground(OnTrackTheme.panel)
    }

    private func content(availableWidth: CGFloat, bottomSafeAreaInset: CGFloat) -> some View {
        VStack(spacing: 0) {
            timeEditorHeader(availableWidth: availableWidth)
                .padding(.horizontal, OnTrackTheme.space5)
                .padding(.top, OnTrackTheme.space5)

            timeEditorPicker
                .padding(.horizontal, OnTrackTheme.space5)
                .padding(.top, OnTrackTheme.space3)

            timeEditorFooter(bottomSafeAreaInset: bottomSafeAreaInset)
        }
        .background(OnTrackTheme.panel)
    }

    private func timeEditorHeader(availableWidth: CGFloat) -> some View {
        ZStack {
            HStack {
                Button {
                    draft = .current(mode: .now)
                } label: {
                    Image(systemName: "clock.arrow.trianglehead.2.counterclockwise.rotate.90")
                        .font(OnTrackFont.icon)
                        .foregroundStyle(isNowSelected ? OnTrackTheme.primary : OnTrackTheme.dimText)
                        .frame(width: OnTrackTheme.controlHeight, height: OnTrackTheme.controlHeight)
                }
                .buttonStyle(OnTrackPressButtonStyle())
                .accessibilityLabel(AppText.now)

                Spacer()

                Button {
                    draft.mode = .lastTrain
                    draft.date = Self.lastTrainDate(for: draft.date)
                } label: {
                    Image(systemName: "moon")
                        .font(OnTrackFont.icon)
                        .foregroundStyle(isLastTrainSelected ? OnTrackTheme.primary : OnTrackTheme.dimText)
                        .frame(width: OnTrackTheme.controlHeight, height: OnTrackTheme.controlHeight)
                }
                .buttonStyle(OnTrackPressButtonStyle())
                .accessibilityLabel(AppText.lastTrain)
            }

            Picker(AppText.timeMode, selection: modeSelection) {
                ForEach([TimeMode.departure, TimeMode.arrival]) { mode in
                    Text(mode.title).tag(mode)
                }
            }
            .pickerStyle(.segmented)
            .frame(
                width: min(
                    OnTrackTheme.timeModePickerMaxWidth,
                    max(
                        OnTrackTheme.timeModePickerMinWidth,
                        availableWidth - OnTrackTheme.controlHeight * 2
                    )
                )
            )
            .frame(minHeight: OnTrackTheme.controlHeight)
        }
        .frame(height: OnTrackTheme.controlHeight)
    }

    private var timeEditorPicker: some View {
        Group {
            if draft.mode == .lastTrain {
                Text(AppText.queryTodayLastTrain)
                    .font(OnTrackFont.title)
                    .foregroundStyle(OnTrackTheme.text)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .frame(height: Self.pickerHeight)
            } else {
                MinuteIntervalDatePicker(
                    selection: selectedTime,
                    dateRange: dateRange,
                    minuteInterval: timePickerMinuteInterval
                )
                .accessibilityLabel(AppText.time)
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: Self.pickerHeight)
        .clipped()
        .tint(OnTrackTheme.primary)
    }

    private func timeEditorFooter(bottomSafeAreaInset: CGFloat) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                Button(AppText.cancel) {
                    dismiss()
                }
                .font(OnTrackFont.action)
                .foregroundStyle(OnTrackTheme.text)
                .frame(maxWidth: .infinity)
                .frame(height: Self.footerButtonHeight)

                Rectangle()
                    .fill(OnTrackTheme.border)
                    .frame(width: 1, height: Self.footerButtonHeight)

                Button(AppText.done) {
                    selection = draft.mode == .now ? .current(mode: .now) : draft
                    dismiss()
                }
                .font(OnTrackFont.action)
                .foregroundStyle(OnTrackTheme.primary)
                .frame(maxWidth: .infinity)
                .frame(height: Self.footerButtonHeight)
            }

            if bottomSafeAreaInset > 0 {
                Color.clear
                    .frame(height: bottomSafeAreaInset)
            }
        }
        .background(OnTrackTheme.panel)
    }
}

private struct RouteSelectorView: View {
    let origin: Station?
    let destination: Station?
    let isLoading: Bool
    let locationAuthorizationStatus: CLAuthorizationStatus
    let isLocationRequesting: Bool
    let locatedOriginId: String
    let originGlyphColor: Color
    let destinationGlyphColor: Color
    let onPickOrigin: () -> Void
    let onPickDestination: () -> Void
    let onRequestLocationAccess: () -> Void
    let onSwap: () -> Void
    @State private var swapFeedbackTrigger = 0

    var body: some View {
        VStack(spacing: 0) {
            StationTrigger(
                title: AppText.origin,
                station: origin,
                isLoading: isLoading,
                glyph: .origin,
                glyphColor: originGlyphColor,
                trailingAction: AnyView(
                    IconPlainButton(
                        systemName: locationSystemName,
                        isLoading: isLocationRequesting,
                        color: isLocatedOrigin ? OnTrackTheme.primary : OnTrackTheme.dimText,
                        action: onRequestLocationAccess
                    )
                    .accessibilityLabel(locationActionLabel)
                ),
                onTap: onPickOrigin
            )

            HStack(spacing: OnTrackTheme.space3) {
                Color.clear
                    .frame(width: OnTrackTheme.routeGlyphColumnWidth, height: OnTrackTheme.routeDividerHeight)
                Rectangle()
                    .fill(OnTrackTheme.border)
                    .frame(height: 1)
            }
            .padding(.leading, OnTrackTheme.space4)
            .padding(.trailing, OnTrackTheme.space4)
            .frame(height: OnTrackTheme.routeDividerHeight)

            StationTrigger(
                title: AppText.destination,
                station: destination,
                isLoading: isLoading,
                glyph: .destination,
                glyphColor: destinationGlyphColor,
                trailingAction: AnyView(
                    IconPlainButton(
                        systemName: "arrow.up.arrow.down",
                        action: {
                            swapFeedbackTrigger += 1
                            onSwap()
                        }
                    )
                    .disabled(origin == nil || destination == nil)
                    .accessibilityLabel(AppText.swapStations)
                ),
                onTap: onPickDestination
            )
        }
        .onTrackPanelSurface(castsShadow: false)
        .sensoryFeedback(.selection, trigger: swapFeedbackTrigger)
    }

    private var hasLocationAuthorization: Bool {
        locationAuthorizationStatus == .authorizedAlways
            || locationAuthorizationStatus == .authorizedWhenInUse
    }

    private var isLocatedOrigin: Bool {
        hasLocationAuthorization
            && !locatedOriginId.isEmpty
            && origin?.id == locatedOriginId
    }

    private var locationSystemName: String {
        guard hasLocationAuthorization else {
            return "location.slash"
        }

        return isLocatedOrigin ? "location.fill" : "location"
    }

    private var locationActionLabel: String {
        guard hasLocationAuthorization else {
            return AppText.enableLocationAccess
        }

        return isLocatedOrigin ? AppText.refreshLocatedOrigin : AppText.useCurrentLocation
    }
}

private struct MinuteIntervalDatePicker: UIViewRepresentable {
    @Binding var selection: Date
    let dateRange: ClosedRange<Date>
    let minuteInterval: Int

    func makeCoordinator() -> Coordinator {
        Coordinator(selection: $selection)
    }

    func makeUIView(context: Context) -> UIDatePicker {
        let picker = UIDatePicker()

        picker.calendar = Formatters.taipeiCalendar
        picker.timeZone = Formatters.taipeiTimeZone
        picker.datePickerMode = .dateAndTime
        picker.preferredDatePickerStyle = .wheels
        picker.minuteInterval = minuteInterval
        picker.minimumDate = dateRange.lowerBound
        picker.maximumDate = dateRange.upperBound
        picker.date = clampedDate(selection)
        picker.addTarget(
            context.coordinator,
            action: #selector(Coordinator.dateChanged(_:)),
            for: .valueChanged
        )

        return picker
    }

    func updateUIView(_ picker: UIDatePicker, context: Context) {
        context.coordinator.selection = $selection
        picker.calendar = Formatters.taipeiCalendar
        picker.timeZone = Formatters.taipeiTimeZone
        picker.datePickerMode = .dateAndTime
        picker.preferredDatePickerStyle = .wheels
        picker.minimumDate = dateRange.lowerBound
        picker.maximumDate = dateRange.upperBound

        if picker.minuteInterval != minuteInterval {
            picker.minuteInterval = minuteInterval
        }

        let nextDate = clampedDate(selection)
        if abs(picker.date.timeIntervalSince(nextDate)) > 0.5 {
            picker.setDate(nextDate, animated: false)
        }
    }

    private func clampedDate(_ date: Date) -> Date {
        if date < dateRange.lowerBound {
            return dateRange.lowerBound
        }

        if date > dateRange.upperBound {
            return dateRange.upperBound
        }

        return date
    }

    final class Coordinator: NSObject {
        var selection: Binding<Date>

        init(selection: Binding<Date>) {
            self.selection = selection
        }

        @MainActor
        @objc func dateChanged(_ picker: UIDatePicker) {
            selection.wrappedValue = picker.date
        }
    }
}

private enum RouteGlyphKind {
    case origin
    case destination
}

private struct StationTrigger: View {
    let title: String
    let station: Station?
    let isLoading: Bool
    let glyph: RouteGlyphKind
    let glyphColor: Color
    var trailingAction: AnyView?
    let onTap: () -> Void

    init(
        title: String,
        station: Station?,
        isLoading: Bool,
        glyph: RouteGlyphKind,
        glyphColor: Color,
        trailingAction: AnyView? = nil,
        onTap: @escaping () -> Void
    ) {
        self.title = title
        self.station = station
        self.isLoading = isLoading
        self.glyph = glyph
        self.glyphColor = glyphColor
        self.trailingAction = trailingAction
        self.onTap = onTap
    }

    var body: some View {
        HStack(alignment: .center, spacing: 0) {
            Button(action: onTap) {
                HStack(spacing: OnTrackTheme.space3) {
                    RouteGlyph(kind: glyph, color: glyphColor)

                    if isLoading {
                        SkeletonBar(width: 96, height: 16)
                            .accessibilityHidden(true)
                    } else {
                        Text(station?.displayName ?? "")
                            .font(OnTrackFont.control)
                            .foregroundStyle(OnTrackTheme.text)
                            .lineLimit(1)
                    }

                    Spacer()
                }
                .padding(.leading, OnTrackTheme.space4)
                .padding(.trailing, OnTrackTheme.space4)
                .frame(maxWidth: .infinity, alignment: .leading)
                .frame(height: OnTrackTheme.routeRowHeight)
                .contentShape(Rectangle())
            }
            .buttonStyle(OnTrackPressButtonStyle())
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(title)
            .accessibilityValue(accessibilityValue)

            if let trailingAction {
                trailingAction
                    .padding(.trailing, OnTrackTheme.space2)
            }
        }
        .frame(height: OnTrackTheme.routeRowHeight)
    }

    private var accessibilityValue: String {
        if isLoading {
            return AppText.loading
        }

        return station?.displayName ?? AppText.notSelected
    }
}

private struct RouteGlyph: View {
    let kind: RouteGlyphKind
    let color: Color

    var body: some View {
        Group {
            switch kind {
            case .origin:
                Circle()
                    .strokeBorder(color, lineWidth: 1)
                    .frame(width: OnTrackTheme.space2, height: OnTrackTheme.space2)
            case .destination:
                Image(systemName: "flag")
                    .font(OnTrackFont.routeGlyph)
                    .foregroundStyle(color)
            }
        }
        .frame(width: OnTrackTheme.routeGlyphColumnWidth, height: 24)
    }
}

private struct TrainListView: View {
    let trains: [TrainInfo]
    let selectedTrain: TrainInfo?
    let isLoading: Bool
    let canLoadSchedule: Bool
    var usePlainEmptyState = false
    let onSelect: (TrainInfo) -> Void
    let expandedTrainNo: String?
    let stationNames: [String: String]
    @State private var selectionFeedbackTrigger = 0

    var body: some View {
        Group {
            if isLoading && trains.isEmpty {
                VStack(spacing: TrainPanelLayout.cardGap) {
                    ForEach(0..<3, id: \.self) { _ in
                        SkeletonTrainCard()
                    }
                }
            } else if !canLoadSchedule {
                emptyState(AppText.chooseRoute)
            } else if trains.isEmpty {
                emptyState(AppText.noTrainsAvailable)
            } else {
                VStack(spacing: TrainPanelLayout.cardGap) {
                    ForEach(trains) { train in
                        TrainCard(
                            train: train,
                            isSelected: selectedTrain?.trainNo == train.trainNo,
                            isExpanded: expandedTrainNo == train.trainNo,
                            stationNames: stationNames
                        ) {
                            selectionFeedbackTrigger += 1
                            onSelect(train)
                        }
                    }
                }
            }
        }
        .sensoryFeedback(.selection, trigger: selectionFeedbackTrigger)
    }

    @ViewBuilder
    private func emptyState(_ message: String) -> some View {
        if usePlainEmptyState {
            PanelEmptyState(message: message)
        } else {
            EmptyPanel(message: message)
        }
    }
}

private struct TrainCard: View {
    let train: TrainInfo
    let isSelected: Bool
    let isExpanded: Bool
    let stationNames: [String: String]
    let onSelect: () -> Void

    private var isZh: Bool { AppLanguageSetting.current.isZh }
    private var isDelayed: Bool { !train.isCancelled && (train.delay ?? 0) > 0 }
    private var duration: String {
        TrainDisplay.tripDuration(departure: train.departureTime, arrival: train.arrivalTime)
    }
    private var fare: String {
        guard let price = TrainDisplay.price(train.price) else {
            return train.transfer == nil ? "" : (isZh ? "票價未提供" : "No fare data")
        }
        return train.splitFare ? (isZh ? "分段購票 " : "2 tickets · ") + price : price
    }

    var body: some View {
        Group {
            if train.isCancelled {
                compactContent
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(accessibilityLabel)
            } else if let change = train.transfer, isSelected && isExpanded {
                timeline(change)
            } else {
                Button(action: onSelect) { compactContent }
                    .buttonStyle(.plain)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(accessibilityLabel)
                    .accessibilityAddTraits(isSelected ? [.isSelected] : [])
            }
        }
        .background(
            isSelected ? OnTrackTheme.primarySubtle : OnTrackTheme.panel,
            in: RoundedRectangle(cornerRadius: OnTrackTheme.radiusPanel)
        )
        .overlay {
            RoundedRectangle(cornerRadius: OnTrackTheme.radiusPanel)
                .strokeBorder(OnTrackTheme.border, lineWidth: 1)
                .allowsHitTesting(false)
        }
    }

    private var compactContent: some View {
        let price = Text(fare)
            .font(OnTrackFont.caption)
            .foregroundStyle(OnTrackTheme.dimText)
            .monospacedDigit()
            .multilineTextAlignment(.trailing)
        return VStack(spacing: TrainPanelLayout.rowGap) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: OnTrackTheme.space2) {
                    timeCluster
                    Spacer(minLength: 0)
                    price
                }
                VStack(alignment: .trailing, spacing: OnTrackTheme.space1) {
                    timeCluster.frame(maxWidth: .infinity, alignment: .leading)
                    price
                }
            }
            .frame(minHeight: TrainPanelLayout.topRowHeight)

            Group {
                if let change = train.transfer {
                    transferSummary(change)
                        .font(OnTrackFont.label)
                } else {
                    HStack(spacing: OnTrackTheme.space2) {
                        identifier(train)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if let line = TrainDisplay.tripLine(train.tripLine) {
                            Text(line)
                                .multilineTextAlignment(.trailing)
                        }
                    }
                    .font(OnTrackFont.metadata.weight(.medium))
                    .minimumScaleFactor(0.85)
                }
            }
            .foregroundStyle(OnTrackTheme.dimText)
            .monospacedDigit()
            .fixedSize(horizontal: false, vertical: true)
            .frame(minHeight: TrainPanelLayout.bottomRowHeight)
        }
        .padding(.horizontal, train.transfer == nil ? TrainPanelLayout.cardHorizontalInset : OnTrackTheme.space4)
        .padding(.vertical, TrainPanelLayout.cardVerticalInset)
        .frame(maxWidth: .infinity, minHeight: TrainPanelLayout.trainCardHeight)
        .contentShape(RoundedRectangle(cornerRadius: OnTrackTheme.radiusPanel))
    }

    private func transferSummary(_ change: TrainTransfer) -> some View {
        let station = Text(isZh ? "於\(change.via)轉乘" : "Change at \(change.via)")
        let arrow = Image(decorative: "LucideArrowRight").accessibilityHidden(true)
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: OnTrackTheme.space1) {
                identifier(change.first)
                arrow
                identifier(change.second)
                Spacer(minLength: OnTrackTheme.space1)
                station
            }
            HStack(spacing: OnTrackTheme.space2) {
                VStack(alignment: .leading, spacing: OnTrackTheme.space1) {
                    identifier(change.first)
                    HStack(spacing: OnTrackTheme.space1) {
                        arrow
                        identifier(change.second)
                    }
                }
                Spacer(minLength: 0)
                station.multilineTextAlignment(.trailing)
            }
        }
    }

    private var timeCluster: some View {
        HStack(spacing: OnTrackTheme.space1) {
            TimeColumn(
                time: train.departureTime,
                adjustedTime: isDelayed ? TrainDisplay.adjustedTime(train.departureTime, delay: train.delay) : nil,
                alignment: .leading,
                isCancelled: train.isCancelled
            )

            TripSeparator(
                duration: train.isCancelled ? AppText.cancelled : duration,
                isCancelled: train.isCancelled
            )

            TimeColumn(
                time: train.arrivalTime,
                adjustedTime: isDelayed ? TrainDisplay.adjustedTime(train.arrivalTime, delay: train.delay) : nil,
                alignment: .trailing,
                isCancelled: train.isCancelled
            )
        }
    }

    private func direction(_ leg: TrainInfo) -> String {
        guard let id = leg.terminusId, let name = stationNames[id], !name.isEmpty else { return "" }
        return isZh ? " 往\(name)" : " to \(name)"
    }

    private func identifier(_ leg: TrainInfo) -> Text {
        let color: Color = switch TrainDisplay.trainTypeEmphasis(leg.trainType) {
        case .neutral: OnTrackTheme.dimText
        case .mixed: OnTrackTheme.primaryMixed
        case .primary: OnTrackTheme.primary
        }
        let type = Text(TrainDisplay.trainType(leg.trainType)).foregroundStyle(color)
        return Text("\(type) \(leg.trainNo)\(direction(leg))")
    }

    private var totalFare: String {
        guard let price = TrainDisplay.price(train.price) else { return fare }
        let split = train.splitFare ? (isZh ? "分段購票 " : "2 tickets · ") : ""
        return split + (isZh ? "共 " : "Total ") + price
    }

    private func timeline(_ change: TrainTransfer) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            TransferLegView(
                start: train.departureTime, end: change.reach,
                origin: train.originStation, destination: change.via,
                service: identifier(change.first), stops: change.firstStops, fare: totalFare
            )
            Text(isZh ? "換車 \(change.wait) 分" : "Change trains · \(change.wait) min")
                .font(OnTrackFont.label)
                .foregroundStyle(OnTrackTheme.dimText)
                .padding(.leading, TransferLegView.inset)
                .padding(.vertical, OnTrackTheme.space2)
                .allowsHitTesting(false)
            TransferLegView(
                start: change.leave, end: train.arrivalTime,
                origin: change.via, destination: train.destinationStation,
                service: identifier(change.second), stops: change.secondStops
            )
        }
        .foregroundStyle(OnTrackTheme.text)
        .monospacedDigit()
        .padding(.vertical, TrainPanelLayout.cardVerticalInset)
        .padding(.horizontal, OnTrackTheme.space4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            // The stop disclosures are independent controls above this full-card target.
            Button(action: onSelect) {
                Color.clear.contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isZh ? "收合\(change.via)轉乘" : "Collapse transfer at \(change.via)")
            .accessibilityAddTraits(.isSelected)
        }
    }

    private var accessibilityLabel: String {
        if train.isCancelled {
            return "\(TrainDisplay.trainType(train.trainType)) \(train.trainNo), \(train.departureTime)–\(train.arrivalTime), \(AppText.cancelled)"
        }
        if let change = train.transfer {
            let first = TrainDisplay.trainIdentifier(trainType: change.first.trainType, number: change.first.trainNo)
            let second = TrainDisplay.trainIdentifier(trainType: change.second.trainType, number: change.second.trainNo)
            let via = isZh ? "於\(change.via)轉乘" : "Change at \(change.via)"
            return "\(train.departureTime), \(first)\(direction(change.first)), \(via), \(second)\(direction(change.second)), \(train.arrivalTime), \(duration), \(fare)"
        }
        return AppText.trainAccessibilityLabel(
            type: TrainDisplay.trainType(train.trainType),
            number: train.trainNo + direction(train),
            departure: train.departureTime,
            arrival: train.arrivalTime,
            duration: duration,
            price: TrainDisplay.price(train.price),
            tripLine: TrainDisplay.tripLine(train.tripLine),
            delay: train.delay,
            isSelected: isSelected
        )
    }
}

private struct TransferLegView: View {
    let start: String
    let end: String
    let origin: String
    let destination: String
    let service: Text
    let stops: [String]?
    var fare: String? = nil
    @State private var showStops = false

    static let inset: CGFloat = 22
    private static let railAxis: CGFloat = 7
    private static let railWidth: CGFloat = 2
    private var isZh: Bool { AppLanguageSetting.current.isZh }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            event(start, origin, first: true)
            VStack(alignment: .leading, spacing: 0) {
                service.font(OnTrackFont.metadata.weight(.medium)).allowsHitTesting(false)
                if let stops, !stops.isEmpty {
                    Button { showStops.toggle() } label: {
                        HStack(spacing: OnTrackTheme.space1) {
                            Image(decorative: "LucideChevronRight")
                                .rotationEffect(.degrees(showStops ? 90 : 0))
                                .accessibilityHidden(true)
                            Text(stopSummary(stops))
                        }
                        .padding(.vertical, OnTrackTheme.space2)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityValue(showStops ? (isZh ? "已展開" : "Expanded") : (isZh ? "已收合" : "Collapsed"))
                    if showStops {
                        stopList(stops)
                            .accessibilityLabel(stops.joined(separator: ", "))
                            .padding(.bottom, OnTrackTheme.space2)
                            .allowsHitTesting(false)
                    }
                } else {
                    Text(stopSummary(stops))
                        .padding(.vertical, OnTrackTheme.space1)
                        .allowsHitTesting(false)
                }
            }
            .font(OnTrackFont.caption)
            .foregroundStyle(OnTrackTheme.dimText)
            .padding(.leading, Self.inset)
            .padding(.top, OnTrackTheme.space1)
            .background(alignment: .leading) { rail }
            event(end, destination, first: false)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func event(_ time: String, _ name: String, first: Bool) -> some View {
        HStack(spacing: OnTrackTheme.space2) {
            Text(time).font(OnTrackFont.time).fixedSize()
            Text(name).font(OnTrackFont.metadata)
            if first, let fare {
                Spacer(minLength: 0)
                Text(fare)
                    .font(OnTrackFont.label)
                    .foregroundStyle(OnTrackTheme.dimText)
                    .multilineTextAlignment(.trailing)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.leading, Self.inset)
        .background(alignment: .leading) {
            GeometryReader { proxy in
                let center = proxy.size.height / 2
                let radius: CGFloat = 6
                rail.frame(height: max(0, center - radius))
                    .offset(y: first ? center + radius : 0)
                Image(decorative: "LucideCircle")
                    .foregroundStyle(OnTrackTheme.primary)
                    .accessibilityHidden(true)
                    .position(x: Self.railAxis, y: proxy.size.height / 2)
            }
        }
        .allowsHitTesting(false)
        .accessibilityElement(children: .combine)
    }

    private var rail: some View {
        Rectangle().fill(OnTrackTheme.primary).frame(width: Self.railWidth)
            .offset(x: Self.railAxis - Self.railWidth / 2)
            .allowsHitTesting(false)
    }

    private func stopList(_ stops: [String]) -> Text {
        stops.dropFirst().reduce(Text(stops.first ?? "")) { result, stop in
            Text("\(result) \(Image(decorative: "LucideArrowRight")) \(stop)")
        }
    }

    private func stopSummary(_ stops: [String]?) -> String {
        let minutes = TrainDisplay.tripMinutes(departure: start, arrival: end)
        let duration = isZh ? "\(minutes) 分" : "\(minutes) min"
        guard let stops else { return duration }
        if stops.isEmpty { return duration + (isZh ? " · 直達" : " · Nonstop") }
        return duration + (isZh ? " · \(stops.count) 站" : " · \(stops.count) " + (stops.count == 1 ? "stop" : "stops"))
    }
}

private struct TripSeparator: View {
    private static let minimumLineWidth: CGFloat = 4

    let duration: String
    var isCancelled = false

    var body: some View {
        HStack(spacing: OnTrackTheme.space1) {
            if !isCancelled { separatorLine }

            Text(duration)
                .font(OnTrackFont.caption)
                .foregroundStyle(isCancelled ? OnTrackTheme.text : OnTrackTheme.dimText)
                .fontWeight(isCancelled ? .semibold : .regular)
                .monospacedDigit()
                .lineLimit(1)
                .fixedSize(horizontal: !isCancelled, vertical: false)
                .minimumScaleFactor(0.85)
                .layoutPriority(1)

            if !isCancelled { separatorLine }
        }
        .frame(width: TrainPanelLayout.tripSeparatorWidth)
    }

    private var separatorLine: some View {
        Rectangle()
            .fill(OnTrackTheme.border)
            .frame(height: 1)
            .frame(minWidth: Self.minimumLineWidth, maxWidth: .infinity)
    }
}

private struct TimeColumn: View {
    let time: String
    let adjustedTime: String?
    let alignment: Alignment
    var isCancelled = false

    var body: some View {
        ZStack {
            Text(time)
                .font(OnTrackFont.time)
                .foregroundStyle(isCancelled ? OnTrackTheme.dimText : OnTrackTheme.text)
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.85)

            if let adjustedTime {
                Text(adjustedTime)
                    .font(OnTrackFont.captionStrong)
                    .foregroundStyle(OnTrackTheme.danger)
                    .monospacedDigit()
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                    .offset(y: -TrainPanelLayout.delayTextOffset)
            }
        }
        .frame(
            width: TrainPanelLayout.timeColumnWidth,
            height: TrainPanelLayout.topRowHeight,
            alignment: alignment
        )
    }
}

private struct StationSearchView: View {
    let title: String
    let stations: [Station]
    let selectedStation: Station?
    let algorithmicStations: [Station]
    let historyStations: [Station]
    let onDismiss: () -> Void
    let onSelect: (Station) -> Void

    @State private var searchText = ""
    @FocusState private var isSearchFocused: Bool

    private var trimmedSearch: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var isSearching: Bool {
        !trimmedSearch.isEmpty
    }

    private var searchPlaceholder: String {
        selectedStation?.displayName ?? AppText.searchStation
    }

    private var resultRows: [StationChoice.Suggestion] {
        StationChoice(stations: stations).suggestions(
            query: trimmedSearch,
            selectedID: selectedStation?.id,
            recommendations: algorithmicStations,
            history: historyStations
        )
    }

    private func dismissSearch() {
        isSearchFocused = false

        DispatchQueue.main.async {
            onDismiss()
        }
    }

    private func selectSearchResult(_ station: Station) {
        isSearchFocused = false

        DispatchQueue.main.async {
            onSelect(station)
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                Text(title)
                    .font(OnTrackFont.title)
                    .foregroundStyle(OnTrackTheme.text)
                    .lineLimit(1)

                HStack {
                    Spacer()

                    Button(action: dismissSearch) {
                        Image(systemName: "xmark")
                            .font(OnTrackFont.symbol)
                            .foregroundStyle(OnTrackTheme.dimText)
                            .frame(width: OnTrackTheme.controlHeight, height: OnTrackTheme.controlHeight)
                    }
                    .buttonStyle(OnTrackPressButtonStyle())
                    .accessibilityLabel(AppText.cancel)
                }
            }
            .frame(minHeight: 52)
            .padding(.horizontal, OnTrackTheme.space3)

            VStack(spacing: 0) {
                HStack(spacing: OnTrackTheme.space3) {
                    Image(systemName: "magnifyingglass")
                        .font(OnTrackFont.icon)
                        .foregroundStyle(OnTrackTheme.dimText)
                        .frame(width: 24)

                    TextField(searchPlaceholder, text: $searchText)
                        .focused($isSearchFocused)
                        .font(OnTrackFont.control)
                        .foregroundStyle(OnTrackTheme.text)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.search)

                    if isSearching {
                        Button {
                            searchText = ""
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(OnTrackFont.symbol)
                                .foregroundStyle(OnTrackTheme.dimText)
                                .frame(width: OnTrackTheme.controlHeight, height: OnTrackTheme.controlHeight)
                        }
                        .buttonStyle(OnTrackPressButtonStyle())
                        .accessibilityLabel(AppText.clear)
                    }
                }
                .padding(.leading, OnTrackTheme.space4)
                .padding(.trailing, OnTrackTheme.space2)
                .frame(minHeight: 64)
                .contentShape(Rectangle())
                .onTapGesture {
                    isSearchFocused = true
                }

                if !resultRows.isEmpty {
                    Rectangle()
                        .fill(OnTrackTheme.border)
                        .frame(height: 1)

                    ScrollView {
                        LazyVStack(spacing: 0) {
                            ForEach(resultRows) { row in
                                StationSearchRow(
                                    station: row.station,
                                    kind: row.kind
                                ) {
                                    selectSearchResult(row.station)
                                }
                            }
                        }
                    }
                    .scrollDismissesKeyboard(.interactively)
                }
            }
            .onTrackPanelSurface()
            .padding(.horizontal, OnTrackTheme.space5)
            .padding(.bottom, OnTrackTheme.space2)
            .frame(maxHeight: .infinity, alignment: .top)
        }
        .frame(maxWidth: OnTrackTheme.modalContentMaxWidth)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(OnTrackTheme.background.ignoresSafeArea())
        .tint(OnTrackTheme.primary)
        .task {
            isSearchFocused = true
        }
    }
}

private extension StationChoice.SuggestionKind {
    var iconSystemName: String {
        switch self {
        case .algorithmic:
            if #available(iOS 26.0, *) {
                "sparkles.2"
            } else {
                "sparkles"
            }
        case .history:
            "clock"
        case .regular:
            "magnifyingglass"
        }
    }

}

private struct StationSearchRow: View {
    let station: Station
    let kind: StationChoice.SuggestionKind
    let onSelect: () -> Void

    var body: some View {
        Button(action: onSelect) {
            HStack(spacing: OnTrackTheme.space3) {
                Image(systemName: kind.iconSystemName)
                    .font(OnTrackFont.symbol)
                    .foregroundStyle(OnTrackTheme.dimText)
                    .frame(width: 24)

                Text(station.displayName)
                    .font(OnTrackFont.control)
                    .foregroundStyle(OnTrackTheme.text)

                Spacer()
            }
            .frame(minHeight: 44)
            .padding(.horizontal, OnTrackTheme.space4)
            .padding(.vertical, OnTrackTheme.space2)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

private enum TrainPanelLayout {
    static let cardHeight: CGFloat = 64
    static let trainCardHeight: CGFloat = 76
    static let cardHorizontalInset = OnTrackTheme.space5
    static let cardVerticalInset = OnTrackTheme.space3
    static let topRowHeight = OnTrackTheme.space6
    static let bottomRowHeight = OnTrackTheme.space6
    static let rowGap = OnTrackTheme.space1 / 2
    static let detailColumnWidth = OnTrackTheme.space6 * 4
    static let timeColumnWidth = OnTrackTheme.space6 * 2 + OnTrackTheme.space2
    static let tripSeparatorWidth = OnTrackTheme.space6 * 2 + OnTrackTheme.space5
    static let delayTextOffset = OnTrackTheme.space3 + 2
    static let cardGap = OnTrackTheme.space2
    static let headerGap = OnTrackTheme.space2
}

private func panelSectionHeader(_ title: String) -> some View {
    Text(title)
        .font(OnTrackFont.control)
        .foregroundStyle(OnTrackTheme.dimText)
}

private struct TrainBoardingPanel: View {
    let message: String?
    let selectedTrain: TrainInfo?
    let isLoading: Bool
    let canLoadSchedule: Bool

    var body: some View {
        boardingSection
            .frame(maxWidth: OnTrackTheme.contentMaxWidth)
            .padding(.horizontal, OnTrackTheme.space5)
            .frame(maxWidth: .infinity)
    }

    private var boardingSection: some View {
        VStack(alignment: .leading, spacing: TrainPanelLayout.headerGap) {
            panelSectionHeader(AppText.shareInfo)
            shareCard
        }
    }

    private var shareCard: some View {
        HStack(spacing: OnTrackTheme.space3) {
            VStack(alignment: .leading, spacing: 0) {
                if isLoading {
                    SkeletonBar(width: 112, height: 16)
                } else {
                    Text(summaryLabel)
                        .font(OnTrackFont.control)
                        .foregroundStyle(selectedTrain == nil ? OnTrackTheme.dimText : OnTrackTheme.text)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .monospacedDigit()
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .layoutPriority(1)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(isLoading ? AppText.loading : summaryLabel)

            ShareLink(item: message ?? "") {
                Image(systemName: "square.and.arrow.up")
                    .font(OnTrackFont.icon)
                    .foregroundStyle(message == nil ? OnTrackTheme.dimText : OnTrackTheme.primary)
                    .frame(width: OnTrackTheme.iconButtonSize, height: OnTrackTheme.iconButtonSize)
                    .contentShape(Rectangle())
            }
            .disabled(message == nil)
            .buttonStyle(OnTrackPressButtonStyle())
            .accessibilityLabel(AppText.shareVia)
        }
        .padding(.leading, OnTrackTheme.space5)
        .padding(.trailing, OnTrackTheme.space2)
        .padding(.vertical, OnTrackTheme.space2)
        .frame(maxWidth: .infinity)
        .frame(minHeight: TrainPanelLayout.cardHeight)
        .onTrackPanelSurface(cornerRadius: OnTrackTheme.radiusPanel, castsShadow: false)
    }

    private var summaryLabel: String {
        return message ?? (canLoadSchedule ? (AppLanguageSetting.current.isZh ? "選擇行程後即可分享" : "Select a journey to share") : AppText.chooseRoute)
    }
}

private struct SettingsSheet: View {
    @Environment(\.dismiss) private var dismiss

    private let headerHeight = OnTrackTheme.space5 + OnTrackTheme.iconButtonSize + OnTrackTheme.routeDividerHeight

    @Binding var appearanceRaw: String
    @Binding var messageFormatRaw: String
    @Binding var electronicTicketOnly: Bool
    @Binding var minimumWait: Int
    @Binding var messageTemplate: String
    let originName: String?
    let destinationName: String?
    @ObservedObject var purchaseManager: SupportPurchaseManager
    @ObservedObject var updateAvailabilityManager: UpdateAvailabilityManager

    @State private var selectedAppIconRaw = AppIconSetting.current.rawValue
    @State private var showsSupportThanks = false
    @State private var editsMessageTemplate = false
    @State private var messageSelection = NSRange(location: 0, length: 0)

    var body: some View {
        GeometryReader { proxy in
            content(
                topSafeAreaInset: proxy.safeAreaInsets.top,
                bottomSafeAreaInset: proxy.safeAreaInsets.bottom
            )
                .frame(width: proxy.size.width, height: proxy.size.height, alignment: .top)
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.automatic)
        .presentationBackground(OnTrackTheme.panel)
        .tint(OnTrackTheme.primary)
        .preferredColorScheme(appearanceSetting.preferredColorScheme)
        .onChange(of: purchaseManager.thankYouDialogID) { _, dialogID in
            showsSupportThanks = dialogID > 0
        }
        .alert(AppText.supportThanks, isPresented: $showsSupportThanks) {
            Button(AppText.done, role: .cancel) {}
        } message: {
            Text(AppText.supportThanksBody)
        }
    }

    private func content(topSafeAreaInset: CGFloat, bottomSafeAreaInset: CGFloat) -> some View {
        ZStack(alignment: .top) {
            if editsMessageTemplate {
                messageEditor(
                    topSafeAreaInset: topSafeAreaInset,
                    bottomSafeAreaInset: bottomSafeAreaInset
                )
            } else {
                ScrollViewReader { scrollProxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 0) {
                            if let availableUpdate = updateAvailabilityManager.availableUpdate {
                                SettingsUpdateGroup(
                                    update: availableUpdate,
                                    onIgnore: updateAvailabilityManager.ignoreAvailableUpdate
                                )

                                SettingsDivider()
                            }

                            if purchaseManager.isSupporter {
                                SettingsAppIconGroup(
                                    selectedRawValue: $selectedAppIconRaw,
                                    onSelect: setAppIcon
                                )

                                SettingsDivider()
                            }

                            SettingsOptionGroup(title: AppText.theme) {
                                ThemePicker(
                                    settings: visibleAppearanceSettings,
                                    selectedRawValue: appearanceRaw,
                                    title: appearanceTitle
                                ) { setting in
                                    setAppearance(setting)
                                }
                            }

                            SettingsDivider()

                            SettingsOptionGroup(title: AppText.preferences) {
                                SettingsNavigationButton(
                                    title: AppText.customizeShareMessage,
                                    detail: currentMessagePreview
                                ) {
                                    migrateLegacyMessageTemplate()
                                    editsMessageTemplate = true
                                }
                                let waitTitle = AppLanguageSetting.current.isZh ? "最短轉乘時間" : "Minimum transfer time"
                                let unit = AppLanguageSetting.current.isZh ? "分鐘" : "min"
                                Menu {
                                    Picker(waitTitle, selection: $minimumWait) {
                                        ForEach([5, 10, 15, 20, 30, 45, 60], id: \.self) { minutes in
                                            Text("\(minutes) \(unit)").tag(minutes)
                                        }
                                    }
                                    .pickerStyle(.inline)
                                } label: {
                                    HStack {
                                        Text(waitTitle)
                                            .font(OnTrackFont.control)
                                            .foregroundStyle(OnTrackTheme.text)
                                        Spacer()
                                        HStack(spacing: OnTrackTheme.space1) {
                                            Text("\(minimumWait) \(unit)")
                                            Image(systemName: "chevron.up.chevron.down")
                                                .font(OnTrackFont.captionStrong)
                                        }
                                        .foregroundStyle(OnTrackTheme.primary)
                                        .fixedSize()
                                    }
                                    .padding(.horizontal, OnTrackTheme.space4)
                                    .frame(minHeight: OnTrackTheme.controlHeight)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(waitTitle)
                                .accessibilityValue("\(minimumWait) \(unit)")
                                SettingsToggleRow(
                                    title: AppText.electronicTicketOnly,
                                    isOn: $electronicTicketOnly
                                )
                                Text(AppText.cardFareNote)
                                    .font(OnTrackFont.caption)
                                    .foregroundStyle(OnTrackTheme.dimText)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .padding(.horizontal, OnTrackTheme.space4)
                            }

                            SettingsDivider()

                            SettingsSupportGroup(purchaseManager: purchaseManager)
                                .id(Self.supportScreenshotSectionID)

                            SettingsDivider()

                            SettingsOptionGroup(title: AppText.links) {
                                SettingsLinkRow(
                                    title: AppText.support,
                                    systemName: "questionmark.circle",
                                    url: supportURL
                                )

                                SettingsLinkRow(
                                    title: AppText.privacyPolicy,
                                    systemName: "hand.raised",
                                    url: privacyURL
                                )
                            }
                        }
                        .padding(.horizontal, OnTrackTheme.space5)
                        .padding(.top, topSafeAreaInset + headerHeight + OnTrackTheme.space4)
                        .padding(.bottom, OnTrackTheme.space5 + bottomSafeAreaInset)
                        .frame(maxWidth: OnTrackTheme.modalContentMaxWidth, alignment: .leading)
                        .frame(maxWidth: .infinity)
                    }
                    .scrollIndicators(.hidden)
#if DEBUG
                    .onAppear {
                        guard scrollsToSupportScreenshotSection else {
                            return
                        }

                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                            scrollProxy.scrollTo(Self.supportScreenshotSectionID, anchor: .center)
                        }
                    }
#endif
                }
            }

            settingsHeader(topSafeAreaInset: topSafeAreaInset)
        }
        .background(OnTrackTheme.panel)
    }

    private static let supportScreenshotSectionID = "support-ontrack-screenshot-section"

    private func messageEditor(
        topSafeAreaInset: CGFloat,
        bottomSafeAreaInset: CGFloat
    ) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: OnTrackTheme.space5) {
                Text(AppText.shareMessageEditorIntro)
                    .font(OnTrackFont.control)
                    .foregroundStyle(OnTrackTheme.dimText)

                VStack(alignment: .leading, spacing: OnTrackTheme.space2) {
                    Text(AppText.preview)
                        .font(OnTrackFont.label)
                        .foregroundStyle(OnTrackTheme.dimText)
                        .tracking(0.4)

                    Text(currentMessagePreview.isEmpty ? AppText.messageEmptyPreview : currentMessagePreview)
                        .font(OnTrackFont.control)
                        .foregroundStyle(OnTrackTheme.text)
                        .frame(maxWidth: .infinity, minHeight: OnTrackTheme.controlHeight, alignment: .leading)
                        .padding(OnTrackTheme.space4)
                        .background(
                            OnTrackTheme.primarySubtle,
                            in: RoundedRectangle(cornerRadius: OnTrackTheme.radiusPanel)
                        )
                        .monospacedDigit()
                }

                VStack(alignment: .leading, spacing: OnTrackTheme.space3) {
                    Text(AppText.message)
                        .font(OnTrackFont.label)
                        .foregroundStyle(OnTrackTheme.dimText)
                        .tracking(0.4)

                    MessageTemplateTextEditor(
                        text: editableMessageTemplate,
                        selectedRange: $messageSelection,
                        textColor: UIColor(OnTrackTheme.text),
                        tokenTextColor: UIColor(OnTrackTheme.primary),
                        tokenBackgroundColor: UIColor(OnTrackTheme.primarySubtle)
                    )
                    .frame(minHeight: 128)
                    .padding(OnTrackTheme.space1)
                    .background(
                        OnTrackTheme.background,
                        in: RoundedRectangle(cornerRadius: OnTrackTheme.radiusPanel)
                    )

                    LazyVGrid(
                        columns: [
                            GridItem(
                                .adaptive(minimum: 92),
                                spacing: OnTrackTheme.space2
                            ),
                        ],
                        alignment: .leading,
                        spacing: OnTrackTheme.space2
                    ) {
                        ForEach(ShareMessageTemplate.fields) { field in
                            Button {
                                insertMessageField(field)
                            } label: {
                                Text(field.title)
                                    .font(OnTrackFont.label)
                                    .foregroundStyle(OnTrackTheme.primary)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.8)
                                    .padding(.horizontal, OnTrackTheme.space3)
                                    .frame(minHeight: OnTrackTheme.controlHeight)
                                    .frame(maxWidth: .infinity)
                                    .background(
                                        OnTrackTheme.primarySubtle,
                                        in: Capsule()
                                    )
                            }
                            .buttonStyle(OnTrackPressButtonStyle())
                        }
                    }
                }

                VStack(alignment: .leading, spacing: OnTrackTheme.space2) {
                    Text(AppText.presets)
                        .font(OnTrackFont.label)
                        .foregroundStyle(OnTrackTheme.dimText)
                        .tracking(0.4)

                    VStack(spacing: OnTrackTheme.space2) {
                        ForEach(ShareMessageTemplate.presets) { preset in
                            messagePresetButton(preset)
                        }
                    }
                }
            }
            .padding(.horizontal, OnTrackTheme.space5)
            .padding(.top, topSafeAreaInset + headerHeight + OnTrackTheme.space4)
            .padding(.bottom, OnTrackTheme.space5 + bottomSafeAreaInset)
            .frame(maxWidth: OnTrackTheme.modalContentMaxWidth, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .scrollIndicators(.hidden)
    }

    private var editableMessageTemplate: Binding<String> {
        Binding(
            get: { currentMessageTemplate },
            set: { template in
                messageTemplate = template
                messageFormatRaw = "custom"
            }
        )
    }

    private func insertMessageField(_ field: ShareMessageTemplate.Field) {
        let source = currentMessageTemplate as NSString
        let range = ShareMessageTemplate.templateRange(
            forDisplayRange: messageSelection,
            in: currentMessageTemplate
        )
        let nextTemplate = source.replacingCharacters(in: range, with: field.token)

        editableMessageTemplate.wrappedValue = nextTemplate
        messageSelection = NSRange(
            location: messageSelection.location + 1,
            length: 0
        )
    }

    @ViewBuilder
    private func messagePresetButton(_ preset: ShareMessageTemplate.Preset) -> some View {
        let isSelected = currentMessageTemplate == preset.template
        let preview = ShareMessageTemplate.render(
            preset.template,
            values: ShareMessageTemplate.sampleValues
        )

        Button {
            editableMessageTemplate.wrappedValue = preset.template
            messageSelection = NSRange(
                location: ShareMessageTemplate.displayLength(preset.template),
                length: 0
            )
        } label: {
            HStack(spacing: OnTrackTheme.space3) {
                VStack(alignment: .leading, spacing: OnTrackTheme.space1) {
                    Text(preset.title)
                        .font(OnTrackFont.control)
                        .foregroundStyle(isSelected ? OnTrackTheme.primary : OnTrackTheme.text)

                    Text(preview)
                        .font(OnTrackFont.label)
                        .foregroundStyle(OnTrackTheme.dimText)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                Image(systemName: "checkmark")
                    .font(OnTrackFont.symbol)
                    .foregroundStyle(OnTrackTheme.primary)
                    .frame(width: OnTrackTheme.space5)
                    .opacity(isSelected ? 1 : 0)
                    .accessibilityHidden(!isSelected)
            }
            .padding(.horizontal, OnTrackTheme.space4)
            .padding(.vertical, OnTrackTheme.space3)
            .frame(minHeight: OnTrackTheme.controlHeight)
            .background(
                isSelected ? OnTrackTheme.primarySubtle : OnTrackTheme.background,
                in: RoundedRectangle(cornerRadius: OnTrackTheme.radiusPanel)
            )
            .contentShape(RoundedRectangle(cornerRadius: OnTrackTheme.radiusPanel))
        }
        .buttonStyle(OnTrackPressButtonStyle())
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    }

    private func settingsHeader(topSafeAreaInset: CGFloat) -> some View {
        VStack(spacing: 0) {
            HStack {
                if editsMessageTemplate {
                    Button {
                        editsMessageTemplate = false
                    } label: {
                        Image(systemName: "arrow.left")
                            .font(OnTrackFont.symbol)
                            .foregroundStyle(OnTrackTheme.dimText)
                            .frame(width: OnTrackTheme.iconButtonSize, height: OnTrackTheme.iconButtonSize)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(OnTrackPressButtonStyle())
                    .accessibilityLabel(AppText.back)
                }

                Text(editsMessageTemplate ? AppText.shareMessageEditor : AppText.settings)
                    .font(OnTrackFont.control)
                    .foregroundStyle(OnTrackTheme.text)
                    .frame(maxWidth: .infinity, alignment: .leading)

                Button(action: dismiss.callAsFunction) {
                    Image(systemName: "xmark")
                        .font(OnTrackFont.symbol)
                        .foregroundStyle(OnTrackTheme.dimText)
                        .frame(width: OnTrackTheme.iconButtonSize, height: OnTrackTheme.iconButtonSize)
                        .contentShape(Rectangle())
                }
                .buttonStyle(OnTrackPressButtonStyle())
                .accessibilityLabel(AppText.cancel)
            }
            .padding(.top, topSafeAreaInset + OnTrackTheme.space5)
            .padding(.horizontal, OnTrackTheme.space5)
            .frame(maxWidth: OnTrackTheme.modalContentMaxWidth)
            .frame(maxWidth: .infinity)

            SettingsDivider()
        }
        .background(OnTrackTheme.panel)
    }

    private var appearanceSetting: AppAppearanceSetting {
        AppAppearanceSetting(rawValue: appearanceRaw) ?? AppAppearanceSetting.current
    }

#if DEBUG
    private var scrollsToSupportScreenshotSection: Bool {
        ProcessInfo.processInfo.environment["ONTRACK_SCREENSHOT_TARGET"] == "support"
            || ProcessInfo.processInfo.arguments.contains("--screenshot-support")
    }
#endif

    private var visibleAppearanceSettings: [AppAppearanceSetting] {
        AppAppearanceSetting.allCases.filter { purchaseManager.isSupporter || !$0.requiresSupporter }
    }

    private var previewOriginName: String {
        originName ?? AppText.exampleOriginStation
    }

    private var previewDestinationName: String {
        destinationName ?? AppText.exampleDestinationStation
    }

    private var currentMessageTemplate: String {
        ShareMessageTemplate.resolved(
            messageTemplate,
            legacyFormatRaw: messageFormatRaw
        )
    }

    private var currentMessagePreview: String {
        var values = ShareMessageTemplate.sampleValues
        values["origin"] = previewOriginName
        values["destination"] = previewDestinationName
        return ShareMessageTemplate.render(currentMessageTemplate, values: values)
    }

    private func appearanceTitle(_ setting: AppAppearanceSetting) -> String {
        switch setting {
        case .system:
            AppText.systemAppearance
        case .light:
            AppText.lightAppearance
        case .dark:
            AppText.darkAppearance
        case .sage:
            AppText.sageTheme
        case .amethyst:
            AppText.amethystTheme
        case .ember:
            AppText.emberTheme
        }
    }

    private func setAppearance(_ setting: AppAppearanceSetting) {
        UserDefaults.standard.set(setting.rawValue, forKey: AppPreferenceKey.appearance)
        appearanceRaw = setting.rawValue
    }

    private func migrateLegacyMessageTemplate() {
        let resolvedTemplate = currentMessageTemplate

        if messageTemplate.isEmpty {
            messageTemplate = resolvedTemplate
            messageFormatRaw = "custom"
        }

        messageSelection = NSRange(
            location: ShareMessageTemplate.displayLength(resolvedTemplate),
            length: 0
        )
    }

    private func setAppIcon(_ setting: AppIconSetting) {
        guard UIApplication.shared.supportsAlternateIcons,
              selectedAppIconRaw != setting.rawValue else {
            return
        }

        UIApplication.shared.setAlternateIconName(setting.alternateIconName) { error in
            guard error == nil else {
                return
            }

            DispatchQueue.main.async {
                selectedAppIconRaw = setting.rawValue
            }
        }
    }

}

private struct SettingsAppIconGroup: View {
    @Binding var selectedRawValue: String
    let onSelect: (AppIconSetting) -> Void

    private let columns = [
        GridItem(.adaptive(minimum: 56), spacing: OnTrackTheme.space3)
    ]

    var body: some View {
        SettingsOptionGroup(title: AppText.appIcon) {
            LazyVGrid(columns: columns, alignment: .leading, spacing: OnTrackTheme.space4) {
                ForEach(AppIconSetting.allCases) { setting in
                    Button {
                        onSelect(setting)
                    } label: {
                        VStack(spacing: OnTrackTheme.space2) {
                            AppIconPreview(setting: setting, isSelected: selectedRawValue == setting.rawValue)

                            Text(setting.title)
                                .font(OnTrackFont.caption)
                                .foregroundStyle(OnTrackTheme.dimText)
                                .lineLimit(1)
                                .minimumScaleFactor(0.76)
                        }
                    }
                    .buttonStyle(OnTrackPressButtonStyle())
                    .accessibilityLabel(setting.title)
                    .accessibilityAddTraits(selectedRawValue == setting.rawValue ? [.isSelected] : [])
                }
            }
            .padding(.vertical, OnTrackTheme.space2)
        }
    }
}

private struct AppIconPreview: View {
    let setting: AppIconSetting
    let isSelected: Bool

    var body: some View {
        Image(setting.previewImageName)
            .resizable()
            .scaledToFill()
        .frame(width: 56, height: 56)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .shadow(color: OnTrackTheme.surfaceShadow, radius: 6, x: 0, y: 3)
        .overlay {
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(isSelected ? OnTrackTheme.primary : OnTrackTheme.border, lineWidth: isSelected ? 2 : 1)
        }
    }
}

private struct ThemePicker: View {
    let settings: [AppAppearanceSetting]
    let selectedRawValue: String
    let title: (AppAppearanceSetting) -> String
    let onSelect: (AppAppearanceSetting) -> Void

    private let columns = [
        GridItem(.adaptive(minimum: 64), spacing: OnTrackTheme.space3)
    ]

    var body: some View {
        LazyVGrid(columns: columns, alignment: .leading, spacing: OnTrackTheme.space4) {
            ForEach(settings) { setting in
                Button {
                    onSelect(setting)
                } label: {
                    VStack(spacing: OnTrackTheme.space2) {
                        ThemeSwatch(setting: setting, isSelected: selectedRawValue == setting.rawValue)

                        Text(title(setting))
                            .font(OnTrackFont.caption)
                            .foregroundStyle(OnTrackTheme.dimText)
                            .lineLimit(1)
                            .minimumScaleFactor(0.76)
                    }
                }
                .buttonStyle(OnTrackPressButtonStyle())
                .accessibilityLabel(title(setting))
                .accessibilityAddTraits(selectedRawValue == setting.rawValue ? [.isSelected] : [])
            }
        }
        .padding(.vertical, OnTrackTheme.space2)
    }
}

private struct ThemeSwatch: View {
    let setting: AppAppearanceSetting
    let isSelected: Bool

    var body: some View {
        Circle()
            .fill(setting.previewColor)
            .frame(width: OnTrackTheme.controlHeight, height: OnTrackTheme.controlHeight)
            .overlay {
                if setting == .system {
                    Circle()
                        .trim(from: 0.5, to: 1)
                        .fill(Color(red: 15 / 255, green: 23 / 255, blue: 42 / 255))
                        .rotationEffect(.degrees(90))
                }
            }
            .overlay {
                Circle()
                    .strokeBorder(isSelected ? OnTrackTheme.primary : OnTrackTheme.border, lineWidth: isSelected ? 2 : 1)
            }
    }
}

private struct SettingsUpdateGroup: View {
    @Environment(\.openURL) private var openURL

    let update: AppUpdate
    let onIgnore: () -> Void

    var body: some View {
        SettingsOptionGroup(title: AppText.updateAvailable) {
            VStack(alignment: .leading, spacing: OnTrackTheme.space3) {
                if let releaseNotes = update.releaseNotes {
                    Text(releaseNotes)
                        .font(OnTrackFont.body)
                        .foregroundStyle(OnTrackTheme.text)
                        .fixedSize(horizontal: false, vertical: true)
                }

                Button {
                    openURL(update.storeURL)
                } label: {
                    Label(
                        AppText.updateToVersion(update.version),
                        systemImage: "arrow.down.circle"
                    )
                    .font(OnTrackFont.action)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: OnTrackTheme.controlHeight)
                }
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.roundedRectangle(radius: OnTrackTheme.radiusControl))

                Button(AppText.ignoreThisVersion, action: onIgnore)
                    .font(OnTrackFont.control)
                    .foregroundStyle(OnTrackTheme.dimText)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: OnTrackTheme.controlHeight)
                    .buttonStyle(OnTrackPressButtonStyle())
            }
            .padding(.vertical, OnTrackTheme.space2)
        }
    }
}

private struct SettingsSupportGroup: View {
    @ObservedObject var purchaseManager: SupportPurchaseManager

    var body: some View {
        SettingsOptionGroup(title: AppText.supportOnTrack) {
            VStack(alignment: .leading, spacing: OnTrackTheme.space3) {
                VStack(spacing: 0) {
                    SettingsActionButton(
                        title: purchaseTitle,
                        systemName: purchaseManager.isSupporter ? "checkmark.circle" : "heart",
                        isLoading: purchaseManager.isLoading,
                        isDisabled: purchaseManager.isSupporter || purchaseManager.isLoading
                    ) {
                        Task {
                            await purchaseManager.purchaseSupporterPack()
                        }
                    }

                    SettingsActionButton(
                        title: AppText.restorePurchases,
                        systemName: "arrow.clockwise",
                        isDisabled: purchaseManager.isLoading
                    ) {
                        Task {
                            await purchaseManager.restorePurchases()
                        }
                    }
                }

                if let statusMessage = purchaseManager.statusMessage {
                    Text(statusMessage)
                        .font(OnTrackFont.caption)
                        .foregroundStyle(OnTrackTheme.dimText)
                }

                if !purchaseManager.isSupporter {
                    Text(AppText.supportOnTrackFootnote)
                        .font(OnTrackFont.caption)
                        .foregroundStyle(OnTrackTheme.dimText)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.vertical, OnTrackTheme.space2)
        }
    }

    private var purchaseTitle: String {
        if purchaseManager.isSupporter {
            return AppText.supported
        }

        guard let displayPrice = purchaseManager.supporterDisplayPrice else {
            return AppText.leaveTip
        }

        return AppText.leaveTip(price: displayPrice)
    }
}

private struct SettingsActionButton: View {
    let title: String
    let systemName: String
    var isLoading = false
    var isDisabled = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: OnTrackTheme.space3) {
                Group {
                    if isLoading {
                        ProgressView()
                            .controlSize(.small)
                            .tint(OnTrackTheme.dimText)
                    } else {
                        Image(systemName: systemName)
                            .font(OnTrackFont.symbol)
                            .foregroundStyle(OnTrackTheme.dimText)
                    }
                }
                .frame(width: OnTrackTheme.space6, height: OnTrackTheme.space6)

                Text(title)
                    .font(OnTrackFont.control)
                    .foregroundStyle(isDisabled ? OnTrackTheme.dimText : OnTrackTheme.text)
                    .lineLimit(1)
                    .minimumScaleFactor(0.82)

                Spacer()
            }
            .padding(.horizontal, OnTrackTheme.space4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .frame(minHeight: OnTrackTheme.controlHeight)
            .contentShape(RoundedRectangle(cornerRadius: OnTrackTheme.radiusControl))
        }
        .buttonStyle(OnTrackPressButtonStyle())
        .disabled(isDisabled)
    }
}

private struct SettingsOptionGroup<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: OnTrackTheme.space2) {
            Text(title)
                .font(OnTrackFont.label)
                .foregroundStyle(OnTrackTheme.dimText)
                .tracking(0.4)

            VStack(spacing: 0) {
                content
            }
        }
        .padding(.vertical, OnTrackTheme.space4)
    }
}

private struct SettingsToggleRow: View {
    let title: String
    @Binding var isOn: Bool

    var body: some View {
        Toggle(title, isOn: $isOn)
            .tint(OnTrackTheme.switchTint)
            .font(OnTrackFont.control)
            .foregroundStyle(OnTrackTheme.text)
            .padding(.horizontal, OnTrackTheme.space4)
            .frame(minHeight: OnTrackTheme.controlHeight)
    }
}

private struct SettingsNavigationButton: View {
    let title: String
    let detail: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: OnTrackTheme.space3) {
                Text(title)
                    .font(OnTrackFont.control)
                    .foregroundStyle(OnTrackTheme.text)
                    .lineLimit(1)

                Spacer()

                Text(detail)
                    .font(OnTrackFont.control)
                    .foregroundStyle(OnTrackTheme.dimText)
                    .lineLimit(1)
                    .minimumScaleFactor(0.72)
                    .multilineTextAlignment(.trailing)
                    .layoutPriority(1)

                Image(systemName: "chevron.right")
                    .font(OnTrackFont.symbol)
                    .foregroundStyle(OnTrackTheme.dimText)
                    .frame(width: OnTrackTheme.space5)
            }
            .padding(.horizontal, OnTrackTheme.space4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .frame(minHeight: OnTrackTheme.controlHeight)
            .background(
                OnTrackTheme.background,
                in: RoundedRectangle(cornerRadius: OnTrackTheme.radiusControl)
            )
            .contentShape(RoundedRectangle(cornerRadius: OnTrackTheme.radiusControl))
        }
        .buttonStyle(OnTrackPressButtonStyle())
    }
}

private struct MessageTemplateTextEditor: UIViewRepresentable {
    @Binding var text: String
    @Binding var selectedRange: NSRange
    let textColor: UIColor
    let tokenTextColor: UIColor
    let tokenBackgroundColor: UIColor

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> UITextView {
        let textView = UITextView()
        textView.delegate = context.coordinator
        textView.backgroundColor = .clear
        textView.adjustsFontForContentSizeCategory = true
        textView.allowsEditingTextAttributes = true
        textView.accessibilityLabel = AppText.message
        textView.textContainerInset = UIEdgeInsets(
            top: OnTrackTheme.space2,
            left: OnTrackTheme.space2,
            bottom: OnTrackTheme.space2,
            right: OnTrackTheme.space2
        )
        textView.textContainer.lineFragmentPadding = 0
        textView.keyboardDismissMode = .interactive
        textView.typingAttributes = baseAttributes
        return textView
    }

    func updateUIView(_ textView: UITextView, context: Context) {
        context.coordinator.parent = self
        // UIKit owns the text and selection until the IME commits marked text.
        guard textView.markedTextRange == nil else { return }
        context.coordinator.isUpdating = true

        if Self.template(from: textView.attributedText) != text {
            textView.attributedText = attributedText
            textView.typingAttributes = baseAttributes
        }

        let displayLength = textView.attributedText.length
        let location = min(selectedRange.location, displayLength)
        let length = min(
            selectedRange.length,
            displayLength - location
        )
        let nextRange = NSRange(location: location, length: length)
        if textView.selectedRange != nextRange {
            textView.selectedRange = nextRange
        }

        context.coordinator.isUpdating = false
    }

    private var baseAttributes: [NSAttributedString.Key: Any] {
        [
            .font: UIFont.preferredFont(forTextStyle: .body),
            .foregroundColor: textColor,
        ]
    }

    private var attributedText: NSAttributedString {
        let result = NSMutableAttributedString()
        let source = text as NSString
        var cursor = 0

        while cursor < source.length {
            let searchRange = NSRange(
                location: cursor,
                length: source.length - cursor
            )
            let nextField = ShareMessageTemplate.fields
                .compactMap { field -> (NSRange, ShareMessageTemplate.Field)? in
                    let range = source.range(of: field.token, range: searchRange)
                    return range.location == NSNotFound ? nil : (range, field)
                }
                .min { $0.0.location < $1.0.location }

            guard let (range, field) = nextField else {
                result.append(NSAttributedString(
                    string: source.substring(from: cursor),
                    attributes: baseAttributes
                ))
                break
            }

            if range.location > cursor {
                result.append(NSAttributedString(
                    string: source.substring(
                        with: NSRange(
                            location: cursor,
                            length: range.location - cursor
                        )
                    ),
                    attributes: baseAttributes
                ))
            }

            result.append(NSAttributedString(
                attachment: MessageTemplateFieldAttachment(
                    field: field,
                    textColor: tokenTextColor,
                    backgroundColor: tokenBackgroundColor
                )
            ))
            cursor = NSMaxRange(range)
        }

        return result
    }

    private static func template(from attributedText: NSAttributedString?) -> String {
        guard let attributedText else { return "" }

        var template = ""
        attributedText.enumerateAttribute(
            .attachment,
            in: NSRange(location: 0, length: attributedText.length)
        ) { value, range, _ in
            if let attachment = value as? MessageTemplateFieldAttachment {
                template += attachment.templateToken
            } else {
                template += attributedText.attributedSubstring(from: range).string
            }
        }
        return template
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: MessageTemplateTextEditor
        var isUpdating = false

        init(parent: MessageTemplateTextEditor) {
            self.parent = parent
        }

        func textViewDidChange(_ textView: UITextView) {
            guard !isUpdating, textView.markedTextRange == nil else { return }
            parent.selectedRange = textView.selectedRange
            parent.text = MessageTemplateTextEditor.template(
                from: textView.attributedText
            )
            textView.typingAttributes = parent.baseAttributes
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard !isUpdating, textView.markedTextRange == nil else { return }
            parent.selectedRange = textView.selectedRange
            textView.typingAttributes = parent.baseAttributes
        }
    }
}

private final class MessageTemplateFieldAttachment: NSTextAttachment {
    let templateToken: String

    init(
        field: ShareMessageTemplate.Field,
        textColor: UIColor,
        backgroundColor: UIColor
    ) {
        templateToken = field.token
        super.init(data: nil, ofType: nil)

        let font = UIFont.preferredFont(forTextStyle: .caption1)
        let attributes: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: textColor,
        ]
        let textSize = (field.title as NSString).size(withAttributes: attributes)
        let size = CGSize(
            width: ceil(textSize.width) + OnTrackTheme.space4,
            height: OnTrackTheme.space6 + OnTrackTheme.space1
        )
        let renderer = UIGraphicsImageRenderer(size: size)
        image = renderer.image { _ in
            backgroundColor.setFill()
            UIBezierPath(
                roundedRect: CGRect(origin: .zero, size: size),
                cornerRadius: size.height / 2
            ).fill()

            (field.title as NSString).draw(
                at: CGPoint(
                    x: OnTrackTheme.space2,
                    y: (size.height - textSize.height) / 2
                ),
                withAttributes: attributes
            )
        }
        bounds = CGRect(
            x: 0,
            y: -OnTrackTheme.space2,
            width: size.width,
            height: size.height
        )
    }

    required init?(coder: NSCoder) {
        nil
    }
}

private struct SettingsDivider: View {
    var body: some View {
        Rectangle()
            .fill(OnTrackTheme.border)
            .frame(height: 1)
    }
}

private struct SettingsLinkRow: View {
    let title: String
    let systemName: String
    let url: URL

    var body: some View {
        Link(destination: url) {
            HStack(spacing: OnTrackTheme.space3) {
                Label(title, systemImage: systemName)
                    .font(OnTrackFont.control)
                    .foregroundStyle(OnTrackTheme.text)
                    .lineLimit(1)
                    .minimumScaleFactor(0.82)

                Spacer()

                Image(systemName: "arrow.up.right")
                    .font(OnTrackFont.accessory)
                    .foregroundStyle(OnTrackTheme.dimText)
            }
            .padding(.horizontal, OnTrackTheme.space4)
            .frame(minHeight: OnTrackTheme.controlHeight)
        }
    }
}

private struct IconPlainButton: View {
    let systemName: String
    var isLoading = false
    var color = OnTrackTheme.dimText
    var showsIndicator = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Group {
                if isLoading {
                    ProgressView()
                        .controlSize(.small)
                        .tint(color)
                } else {
                    Image(systemName: systemName)
                        .font(OnTrackFont.icon)
                        .foregroundStyle(color)
                }
            }
            .frame(width: OnTrackTheme.iconButtonSize, height: OnTrackTheme.iconButtonSize)
            .contentShape(Rectangle())
            .overlay(alignment: .topTrailing) {
                if showsIndicator {
                    Circle()
                        .fill(OnTrackTheme.primary)
                        .frame(width: OnTrackTheme.space2, height: OnTrackTheme.space2)
                        .padding(OnTrackTheme.space2)
                        .accessibilityHidden(true)
                }
            }
        }
        .buttonStyle(OnTrackPressButtonStyle())
    }
}

private struct EmptyPanel: View {
    let message: String

    var body: some View {
        Text(message)
            .font(OnTrackFont.body)
            .foregroundStyle(OnTrackTheme.dimText)
            .frame(maxWidth: .infinity)
            .padding(OnTrackTheme.space5)
            .onTrackPanelSurface()
    }
}

private struct PanelEmptyState: View {
    let message: String

    var body: some View {
        Text(message)
            .font(OnTrackFont.body)
            .foregroundStyle(OnTrackTheme.dimText)
            .frame(maxWidth: .infinity, minHeight: TrainPanelLayout.cardHeight)
            .padding(.horizontal, OnTrackTheme.space4)
            .onTrackPanelSurface()
    }
}

private struct SkeletonTrainCard: View {
    var body: some View {
        VStack(spacing: TrainPanelLayout.rowGap) {
            HStack(spacing: OnTrackTheme.space2) {
                SkeletonBar(width: 44, height: 14)

                HStack(spacing: OnTrackTheme.space1) {
                    SkeletonBar(width: 8, height: 1)
                    SkeletonBar(width: 32, height: 10)
                    SkeletonBar(width: 8, height: 1)
                }
                .frame(width: TrainPanelLayout.tripSeparatorWidth)

                SkeletonBar(width: 44, height: 14)

                Spacer(minLength: OnTrackTheme.space2)

                SkeletonBar(width: 40, height: 10)
            }
            .frame(height: TrainPanelLayout.topRowHeight)

            HStack(spacing: OnTrackTheme.space2) {
                HStack(spacing: OnTrackTheme.space1) {
                    SkeletonBar(width: 36, height: 12)
                    SkeletonBar(width: 32, height: 12)
                }

                Spacer()

                SkeletonBar(width: 64, height: 12)
            }
            .frame(height: TrainPanelLayout.bottomRowHeight)
        }
        .padding(.horizontal, TrainPanelLayout.cardHorizontalInset)
        .padding(.vertical, TrainPanelLayout.cardVerticalInset)
        .frame(maxWidth: .infinity)
            .frame(height: TrainPanelLayout.trainCardHeight)
            .background(
                OnTrackTheme.panel,
                in: RoundedRectangle(cornerRadius: OnTrackTheme.radiusPanel)
            )
            .overlay {
                RoundedRectangle(cornerRadius: OnTrackTheme.radiusPanel)
                    .strokeBorder(OnTrackTheme.border, lineWidth: 1)
            }
            .accessibilityHidden(true)
    }
}

private struct SkeletonBar: View {
    let width: CGFloat
    let height: CGFloat

    var body: some View {
        RoundedRectangle(cornerRadius: height / 2)
            .fill(OnTrackTheme.dimText.opacity(0.18))
            .frame(width: width, height: height)
    }
}

private struct OnTrackPressButtonStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(isEnabled ? 1 : 0.48)
            .scaleEffect(isEnabled && configuration.isPressed && !reduceMotion ? 0.96 : 1)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

private enum OnTrackFont {
    static let accessory = Font.subheadline.weight(.semibold)
    static let action = Font.body.weight(.semibold)
    static let body = Font.body
    static let caption = Font.caption
    static let captionStrong = Font.caption.weight(.bold)
    static let chevron = Font.caption.weight(.bold)
    static let control = Font.body.weight(.semibold)
    static let icon = Font.title3.weight(.semibold)
    static let label = Font.caption.weight(.medium)
    static let metadata = Font.subheadline
    static let routeGlyph = Font.caption.weight(.bold)
    static let symbol = Font.body.weight(.semibold)
    static let time = Font.subheadline.weight(.bold)
    static let title = Font.headline
}

private extension View {
    func onTrackPanelSurface(
        cornerRadius: CGFloat = OnTrackTheme.radiusPanel,
        ringColor: Color = OnTrackTheme.border,
        castsShadow: Bool = true
    ) -> some View {
        background(OnTrackTheme.panel, in: RoundedRectangle(cornerRadius: cornerRadius))
            .onTrackSurfaceRing(cornerRadius: cornerRadius, ringColor: ringColor, castsShadow: castsShadow)
    }

    func onTrackSurfaceRing(
        cornerRadius: CGFloat = OnTrackTheme.radiusPanel,
        ringColor: Color = OnTrackTheme.border,
        castsShadow: Bool = true
    ) -> some View {
        overlay {
            RoundedRectangle(cornerRadius: cornerRadius)
                .stroke(ringColor, lineWidth: 1)
        }
        .shadow(
            color: castsShadow ? OnTrackTheme.surfaceShadow : .clear,
            radius: castsShadow ? 8 : 0,
            x: 0,
            y: castsShadow ? 4 : 0
        )
    }
}

private extension AppAppearanceSetting {
    var preferredColorScheme: ColorScheme? {
        switch self {
        case .system:
            nil
        case .light, .sage:
            .light
        case .dark, .amethyst, .ember:
            .dark
        }
    }

    var previewColor: Color {
        switch self {
        case .system:
            Color(red: 248 / 255, green: 250 / 255, blue: 252 / 255)
        case .light:
            .white
        case .dark:
            Color(red: 15 / 255, green: 23 / 255, blue: 42 / 255)
        case .sage:
            Color(red: 101 / 255, green: 145 / 255, blue: 87 / 255)
        case .amethyst:
            Color(red: 173 / 255, green: 150 / 255, blue: 218 / 255)
        case .ember:
            Color(red: 209 / 255, green: 105 / 255, blue: 35 / 255)
        }
    }
}

private enum OnTrackTheme {
    static var background: Color {
        switch AppAppearanceSetting.current {
        case .sage:
            return Color(red: 246 / 255, green: 250 / 255, blue: 244 / 255)
        case .amethyst:
            return Color(red: 24 / 255, green: 22 / 255, blue: 32 / 255)
        case .ember:
            return Color(red: 35 / 255, green: 31 / 255, blue: 31 / 255)
        case .system, .light, .dark:
            break
        }

        return adaptiveColor(
            light: UIColor(red: 248 / 255, green: 250 / 255, blue: 252 / 255, alpha: 1),
            dark: UIColor(red: 15 / 255, green: 23 / 255, blue: 42 / 255, alpha: 1)
        )
    }

    static var panel: Color {
        switch AppAppearanceSetting.current {
        case .sage:
            return Color(red: 255 / 255, green: 255 / 255, blue: 252 / 255)
        case .amethyst:
            return Color(red: 38 / 255, green: 34 / 255, blue: 50 / 255)
        case .ember:
            return Color(red: 48 / 255, green: 42 / 255, blue: 42 / 255)
        case .system, .light, .dark:
            break
        }

        return adaptiveColor(
            light: .white,
            dark: UIColor(red: 30 / 255, green: 41 / 255, blue: 59 / 255, alpha: 1)
        )
    }

    static var border: Color {
        switch AppAppearanceSetting.current {
        case .sage:
            return Color(red: 101 / 255, green: 145 / 255, blue: 87 / 255).opacity(0.18)
        case .amethyst:
            return Color(red: 173 / 255, green: 150 / 255, blue: 218 / 255).opacity(0.18)
        case .ember:
            return Color(red: 209 / 255, green: 105 / 255, blue: 35 / 255).opacity(0.16)
        case .system, .light, .dark:
            break
        }

        return adaptiveColor(
            light: UIColor.black.withAlphaComponent(0.10),
            dark: UIColor.white.withAlphaComponent(0.10)
        )
    }

    static var text: Color {
        switch AppAppearanceSetting.current {
        case .sage:
            return Color(red: 25 / 255, green: 42 / 255, blue: 24 / 255)
        case .amethyst:
            return Color(red: 245 / 255, green: 240 / 255, blue: 255 / 255)
        case .ember:
            return Color(red: 255 / 255, green: 246 / 255, blue: 239 / 255)
        case .system, .light, .dark:
            break
        }

        return adaptiveColor(
            light: UIColor(red: 15 / 255, green: 23 / 255, blue: 42 / 255, alpha: 1),
            dark: UIColor(red: 241 / 255, green: 245 / 255, blue: 249 / 255, alpha: 1)
        )
    }

    static var dimText: Color {
        dimText(for: AppAppearanceSetting.current)
    }

    static func routeDot(for setting: AppAppearanceSetting) -> Color {
        dimText(for: setting)
    }

    static func routeFlag(for setting: AppAppearanceSetting) -> Color {
        primary(for: setting)
    }

    private static func dimText(for setting: AppAppearanceSetting) -> Color {
        switch setting {
        case .sage:
            return Color(red: 83 / 255, green: 105 / 255, blue: 74 / 255)
        case .amethyst:
            return Color(red: 189 / 255, green: 178 / 255, blue: 213 / 255)
        case .ember:
            return Color(red: 205 / 255, green: 184 / 255, blue: 172 / 255)
        case .system, .light, .dark:
            break
        }

        return adaptiveColor(
            light: UIColor(red: 71 / 255, green: 85 / 255, blue: 105 / 255, alpha: 1),
            dark: UIColor(red: 169 / 255, green: 185 / 255, blue: 207 / 255, alpha: 1)
        )
    }

    static var primary: Color {
        primary(for: AppAppearanceSetting.current)
    }

    private static func primary(for setting: AppAppearanceSetting) -> Color {
        switch setting {
        case .sage:
            Color(red: 52 / 255, green: 102 / 255, blue: 45 / 255)
        case .amethyst:
            Color(red: 197 / 255, green: 165 / 255, blue: 255 / 255)
        case .ember:
            Color(red: 255 / 255, green: 164 / 255, blue: 92 / 255)
        case .system, .light, .dark:
            adaptiveColor(
                light: UIColor(red: 24 / 255, green: 88 / 255, blue: 184 / 255, alpha: 1),
                dark: UIColor(red: 133 / 255, green: 186 / 255, blue: 255 / 255, alpha: 1)
            )
        }
    }

    static var primaryMixed: Color {
        switch AppAppearanceSetting.current {
        case .sage:
            Color(red: 72 / 255, green: 102 / 255, blue: 64 / 255)
        case .amethyst:
            Color(red: 193 / 255, green: 177 / 255, blue: 224 / 255)
        case .ember:
            Color(red: 233 / 255, green: 178 / 255, blue: 142 / 255)
        case .system, .light, .dark:
            adaptiveColor(
                light: UIColor(red: 54 / 255, green: 95 / 255, blue: 152 / 255, alpha: 1),
                dark: UIColor(red: 145 / 255, green: 174 / 255, blue: 214 / 255, alpha: 1)
            )
        }
    }

    // The switch's white thumb needs a deeper fill than dark-mode text.
    static var switchTint: Color {
        switch AppAppearanceSetting.current {
        case .sage: Color(red: 82 / 255, green: 128 / 255, blue: 71 / 255)
        case .amethyst: Color(red: 136 / 255, green: 102 / 255, blue: 187 / 255)
        case .ember: Color(red: 196 / 255, green: 96 / 255, blue: 27 / 255)
        case .system, .light, .dark: Color(red: 53 / 255, green: 125 / 255, blue: 233 / 255)
        }
    }

    static var primarySubtle: Color {
        switch AppAppearanceSetting.current {
        case .sage:
            return Color(red: 101 / 255, green: 145 / 255, blue: 87 / 255).opacity(0.14)
        case .amethyst:
            return Color(red: 173 / 255, green: 150 / 255, blue: 218 / 255).opacity(0.22)
        case .ember:
            return Color(red: 209 / 255, green: 105 / 255, blue: 35 / 255).opacity(0.22)
        case .system, .light, .dark:
            break
        }

        return adaptiveColor(
            light: UIColor(red: 53 / 255, green: 125 / 255, blue: 233 / 255, alpha: 0.12),
            dark: UIColor(red: 53 / 255, green: 125 / 255, blue: 233 / 255, alpha: 0.20)
        )
    }

    static var danger: Color {
        adaptiveColor(
            light: UIColor(red: 181 / 255, green: 28 / 255, blue: 50 / 255, alpha: 1),
            dark: UIColor(red: 255 / 255, green: 147 / 255, blue: 157 / 255, alpha: 1)
        )
    }

    static var surfaceShadow: Color {
        switch AppAppearanceSetting.current {
        case .sage:
            return Color(red: 34 / 255, green: 65 / 255, blue: 28 / 255).opacity(0.07)
        case .amethyst:
            return Color.black.opacity(0.18)
        case .ember:
            return Color.black.opacity(0.18)
        case .system, .light, .dark:
            break
        }

        return adaptiveColor(
            light: UIColor.black.withAlphaComponent(0.04),
            dark: UIColor.black.withAlphaComponent(0.12)
        )
    }

    static let radiusControl: CGFloat = 8
    static let radiusPanel: CGFloat = 12
    static let controlHeight: CGFloat = 44
    static let iconButtonSize: CGFloat = 44
    static let routeGlyphColumnWidth: CGFloat = 24
    static let routeDividerHeight: CGFloat = 1
    static let routeRowHeight: CGFloat = 56
    static let contentMaxWidth: CGFloat = 520
    static let modalContentMaxWidth: CGFloat = 640
    static let timeModePickerMaxWidth: CGFloat = 260
    static let timeModePickerMinWidth: CGFloat = 192

    static let space1: CGFloat = 4
    static let space2: CGFloat = 8
    static let space3: CGFloat = 12
    static let space4: CGFloat = 16
    static let space5: CGFloat = 20
    static let space6: CGFloat = 24

    private static func adaptiveColor(light: UIColor, dark: UIColor) -> Color {
        Color(UIColor { traitCollection in
            traitCollection.userInterfaceStyle == .dark ? dark : light
        })
    }
}

#Preview {
    ContentView()
}
