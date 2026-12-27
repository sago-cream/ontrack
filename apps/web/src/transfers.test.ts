import { expect, test } from 'bun:test';

import {
    storySchedule,
    storyTrains,
    transferMock,
} from './fixtures/storyFixtures';
import {
    compareTrips,
    groupCalls,
    intermediateStops,
    planTrips,
    rankedTrains,
    totalFare,
} from './transfers';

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

test('finds the fastest common stop and compares against a later direct express', () => {
    const groups = groupCalls({
        ...storySchedule,
        connections: {
            first: [
                {
                    trainNo: '1',
                    trainType: '區間',
                    direction: 0,
                    anchor: '08:00',
                    calls: [
                        ['a', '08:15'],
                        ['b', '08:30'],
                    ],
                },
            ],
            second: [
                {
                    trainNo: '2',
                    trainType: '自強',
                    direction: 0,
                    anchor: '09:00',
                    calls: [['a', '08:25']],
                },
                {
                    trainNo: '3',
                    trainType: '自強',
                    direction: 0,
                    anchor: '08:55',
                    calls: [['b', '08:35']],
                },
            ],
        },
    });
    const express = {
        ...first,
        trainNo: '5',
        departureTime: '08:20',
        arrivalTime: '09:00',
    };
    const local = { ...first, arrivalTime: '09:30' };
    const result = compareTrips(
        [local, express],
        groups,
        '08:00',
        'now',
        false,
        5
    );
    expect(result.baseline.first).toBe(express);
    expect(result.alternatives.map((t) => t.via)).toEqual(['b']);
    expect(result.gains(result.alternatives[0])).toBe(5);
    expect(
        compareTrips([local, express], groups, '08:00', 'now', false, 10)
            .alternatives
    ).toHaveLength(0);
    expect(
        compareTrips([], groups, '08:00', 'now', false, 10).alternatives[0].via
    ).toBe('a');
    expect(
        compareTrips([express], groups, '09:00', 'arrival', false, 5)
            .alternatives
    ).toHaveLength(0);
});

test('mixed recommendations respond to delay, buffer and direct express', () => {
    function results(key: Parameters<typeof transferMock>[0], minimum = 5) {
        const schedule = transferMock(key);
        return rankedTrains(
            schedule.trains,
            groupCalls(schedule),
            '09:41',
            'departure',
            false,
            minimum,
            (id) => id
        );
    }
    expect(results('fast').map((r) => r.arrivalTime)).toEqual([
        '11:45',
        '11:56',
        '12:04',
    ]);
    expect(results('fast')[0].price).toBe(502);
    expect(results('delay')[0].transfer?.via).toBe('1210');
    expect(results('fast', 10)[0].transfer?.via).toBe('1210');
    expect(results('direct')[0].trainNo).toBe('131');
    expect(results('direct').every((t) => !t.transfer)).toBe(true);
});

test('a transfer fare requires both legs', () => {
    expect(totalFare(22, 480)).toBe(502);
    expect(totalFare(null, 480)).toBeNull();
    expect(totalFare(22, undefined)).toBeNull();
    expect(totalFare(0, 480)).toBe(480);
});

test('stop disclosure respects travel order and distinguishes missing data from nonstop', () => {
    const leg = { ...first, stopIds: ['b', 'a', 'via', 'beyond'] };
    expect(intermediateStops(leg, 'via', true)).toEqual(['a', 'b']);
    expect(intermediateStops(leg, 'via', false)).toEqual(['b', 'a']);
    expect(intermediateStops(leg, 'b', false)).toEqual([]);
    expect(intermediateStops(first, 'via', true)).toBeUndefined();
    expect(intermediateStops(leg, 'missing', false)).toBeUndefined();
});

test('exact transfer ties choose stable train pairs and the lowest matching station ID', () => {
    const groups = ['9999', '1000'].map((id) => ({
        id,
        first: ['200', '100'].map((trainNo) => ({ ...first, trainNo })),
        second: ['400', '300'].map((trainNo) => ({ ...second, trainNo })),
    }));
    for (const mode of ['departure', 'lastTrain', 'arrival'] as const) {
        const results = rankedTrains(
            [],
            groups,
            mode === 'departure' ? '08:00' : '09:10',
            mode,
            false,
            5,
            (id) => id
        );
        expect(results.map((row) => row.trainNo)).toEqual([
            '100:1000:300',
            '100:1000:400',
            '200:1000:300',
        ]);
    }
});
