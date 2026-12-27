import { expect, test } from 'bun:test';

import { connectionTrains } from '../src/connections';

function train(no: string, ids: string[]) {
    return {
        TrainInfo: {
            TrainNo: no,
            Direction: 1,
            TrainTypeName: { Zh_tw: '區間' },
        },
        StopTimes: ids.map((id, i) => ({
            StationID: id,
            StationName: { Zh_tw: id },
            ArrivalTime: '08:0' + i,
            DepartureTime: '08:1' + i,
            SuspendedFlag: id === 'closed' ? 1 : 0,
        })),
    };
}
test('connections require usable stops in travel order on both trains', () => {
    const day = [
        train('1', ['before', 'start', 'x', 'closed', 'unshared']),
        train('2', ['before', 'closed', 'x', 'end', 'after']),
        train('3', ['start', 'after']),
    ];
    const result = connectionTrains(day, 'start', 'end', new Map([['1', 4]]));
    expect(result.first).toHaveLength(1);
    expect(result.second).toHaveLength(1);
    expect(result.first[0].delay).toBe(4);
    expect(result.first[0].calls).toEqual([['x', '08:02']]);
    expect(result.second[0].calls).toEqual([['x', '08:12']]);
});
