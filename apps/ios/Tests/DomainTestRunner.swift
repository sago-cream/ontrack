@main
enum DomainTestRunner {
    static func main() async throws {
        StationChoiceTests.run()
        try await ScheduleAcquisitionTests.run()
        WidgetSnapshotProjectionTests.run()
    }
}

func expect(_ condition: @autoclosure () -> Bool, _ message: String) {
    guard condition() else { fatalError(message) }
}
