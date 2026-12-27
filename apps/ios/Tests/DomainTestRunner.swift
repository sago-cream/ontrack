@main
enum DomainTestRunner {
    static func main() async throws {
        StationChoiceTests.run()
        try await ScheduleAcquisitionTests.run()
        WidgetSnapshotProjectionTests.run()
    }
}
