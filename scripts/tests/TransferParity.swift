import Foundation

private struct Query: Decodable {
    let mode: String
    let target: String
    let card: Bool
    let wait: Int
    let expected: [String]
}

private struct Fixture: Decodable {
    let label: String
    let schedule: ScheduleResponse
    let queries: [Query]
}

private struct Batch: Decodable {
    let stations: [Station]
    let fixtures: [Fixture]
}

@main
struct TransferParity {
    static func main() throws {
        let data = FileHandle.standardInput.readDataToEndOfFile()
        let batch = try JSONDecoder().decode(Batch.self, from: data)
        var count = 0
        var failures = 0
        for fixture in batch.fixtures {
            for query in fixture.queries {
                guard let mode = TimeMode(rawValue: query.mode) else {
                    throw CocoaError(.coderInvalidValue)
                }
                let display = TrainDisplay.journeys(
                    schedule: fixture.schedule, stations: batch.stations, targetTime: query.target,
                    timeMode: mode, electronicTicketOnly: query.card, minimumWait: query.wait
                )
                let rows = display.trains.map { train in
                    [train.trainNo, train.departureTime, train.arrivalTime,
                     train.price.map(String.init) ?? "", train.transfer.map { String($0.wait) } ?? ""]
                        .joined(separator: "/")
                }
                let actual = [display.recommendedTrain?.trainNo ?? ""] + rows
                count += 1
                if actual != query.expected {
                    failures += 1
                    if failures <= 5 {
                        print("\(fixture.label) \(query.mode) \(query.target) card=\(query.card) wait=\(query.wait)")
                        print("Web \(query.expected)\niOS \(actual)")
                    }
                }
            }
        }
        print("\(batch.fixtures.count) schedules, \(count) comparisons, \(failures) mismatches")
        if failures > 0 || count == 0 { exit(1) }
    }
}
