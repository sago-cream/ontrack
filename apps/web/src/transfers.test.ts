import { expect, test } from 'bun:test';

import { storyTrains } from './fixtures/storyFixtures';
import { planTrips } from './transfers';

const first = {
    ...storyTrains[0],
    departureTime: '08:00',
    arrivalTime: '08:40',
};
const second = {
    ...first,
    trainNo: '999',
    departureTime: '08:50',
    arrivalTime: '09:10',
};
test('changes use effective times and exclude short or same-train connections', () => {
    const plan = (a = first, b = second) =>
        planTrips([], [a], [b], '08:00', 'now', false, 5);
    expect(plan({ ...first, delay: 5 })[0].wait).toBe(5);
    expect(plan({ ...first, delay: 6 })).toHaveLength(0);
    expect(plan(first, { ...second, trainNo: first.trainNo })).toHaveLength(0);
    expect(plan(first, { ...second, status: 'cancelled' })).toHaveLength(0);
    expect(plan(first, { ...second, arrivalTime: '00:10' })).toHaveLength(0);
});
test('respects time, minimum, ticket type and direct competition', () => {
    const direct = {
        ...second,
        trainNo: '100',
        departureTime: '08:01',
        arrivalTime: '09:12',
    };
    expect(
        planTrips(
            [direct],
            [first],
            [second],
            '08:00',
            'departure',
            false,
            10
        ).map((t) => t.first.trainNo)
    ).toEqual([first.trainNo, direct.trainNo]);
    expect(
        planTrips([direct], [first], [second], '09:11', 'arrival', false, 10)
    ).toHaveLength(1);
    expect(
        planTrips(
            [direct],
            [first],
            [second],
            '23:59',
            'lastTrain',
            false,
            10
        )[0].first
    ).toBe(direct);
    expect(
        planTrips([], [first], [second], '08:00', 'departure', false, 11)
    ).toHaveLength(0);
    expect(
        planTrips(
            [],
            [first],
            [{ ...second, trainType: '普悠瑪' }],
            '08:00',
            'now',
            true,
            5
        )
    ).toHaveLength(0);
});
