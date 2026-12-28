import { expect, test } from 'bun:test';
import { storySchedule, storyTrains } from './fixtures/storyFixtures';
import {
    expireBoard,
    nextExpiry,
    predictionDeadline,
    scheduleNotice,
} from './predictions';
import { groupCalls, rankedTrains } from './transfers';

const received = Date.parse('2026-12-28T08:40:00+08:00');
const meta = {
    scheduleCacheStatus: 'hit',
    scheduleSnapshotFetchedAt: null,
    liveDataStatus: 'fresh',
    liveDataFetchedAt: null,
    liveDataAgeSeconds: 540,
} as const;
test('an expired onward delay cannot create a transfer when the minimum wait changes', () => {
    const first = {
        ...storyTrains[0],
        departureTime: '08:50',
        arrivalTime: '09:00',
        delay: 0,
    };
    const second = {
        ...first,
        trainNo: '200',
        departureTime: '08:59',
        arrivalTime: '09:19',
        delay: 6,
    };
    const direct = {
        ...first,
        trainNo: '300',
        departureTime: '08:55',
        arrivalTime: '09:35',
        delay: 2,
    };
    const board = {
        trains: [direct],
        groups: [
            {
                id: 'via',
                first: [first],
                second: [second],
                firstDeadline: received + 60000,
                secondDeadline: received + 60000,
            },
        ],
        deadline: predictionDeadline(meta, received),
        fetchedAt: received,
    };
    const rows = (now: number, minimum: number) => {
        const { trains, groups } = expireBoard(board, now);
        return rankedTrains(
            trains,
            groups,
            '08:40',
            'departure',
            false,
            minimum,
            (id) => id
        );
    };
    expect(rows(received, 10)[0].trainNo).toBe('300');
    expect(rows(received, 5)[0].transfer?.second.delay).toBe(6);
    expect(rows(received + 120000, 5).map((t) => [t.trainNo, t.delay])).toEqual(
        [['300', undefined]]
    );
    expect(
        expireBoard(board, received + 120000).groups[0].second[0].delay
    ).toBeUndefined();
});
test('age and absolute timestamps both bound predictions, including the start of peak', () => {
    expect(predictionDeadline(meta, received)).toBe(received + 60000);
    expect(
        predictionDeadline(
            {
                ...meta,
                liveDataFetchedAt: new Date(received - 590000).toISOString(),
            },
            received
        )
    ).toBe(received + 10000);
    const dawn = Date.parse('2026-12-28T05:59:00+08:00');
    expect(predictionDeadline({ ...meta, liveDataAgeSeconds: 800 }, dawn)).toBe(
        dawn + 60000
    );
    expect(
        predictionDeadline({ ...meta, liveDataStatus: 'unavailable' }, received)
    ).toBe(0);
    const cancelled = {
        ...storyTrains[0],
        status: 'cancelled' as const,
        delay: 10,
    };
    expect(
        expireBoard(
            {
                deadline: 0,
                trains: [cancelled],
                groups: [],
                fetchedAt: received,
            },
            received
        ).trains[0].status
    ).toBe('cancelled');
});

test('grouping live calls never converts a cancellation to on time', () => {
    const groups = groupCalls({
        ...storySchedule,
        connections: {
            first: [
                {
                    trainNo: '101',
                    trainType: 'Local',
                    direction: 0,
                    anchor: '08:00',
                    status: 'cancelled',
                    delay: 0,
                    calls: [['via', '08:20']],
                },
            ],
            second: [],
        },
    });
    expect(groups.flatMap((g) => g.first)).toEqual([]);
});

test('an unavailable fallback leg cannot erase a fresh inbound delay', () => {
    const first = {
        ...storyTrains[0],
        departureTime: '08:50',
        arrivalTime: '09:00',
        delay: 10,
    };
    const second = {
        ...first,
        trainNo: '200',
        departureTime: '09:06',
        arrivalTime: '09:25',
        delay: 4,
    };
    const board = expireBoard(
        {
            trains: [first],
            deadline: received + 20000,
            fetchedAt: received,
            groups: [
                {
                    id: 'via',
                    first: [first],
                    second: [second],
                    firstDeadline: received + 60000,
                    secondDeadline: 0,
                },
            ],
        },
        received
    );
    expect(board.groups[0].second[0].delay).toBeUndefined();
    expect(board.trains[0].delay).toBe(10);
    expect(nextExpiry(board)).toBe(received + 20000);
    const later = expireBoard(board, received + 21000);
    expect(nextExpiry(later)).toBe(received + 60000);
    expect(
        rankedTrains(
            [],
            later.groups,
            '08:40',
            'departure',
            false,
            5,
            (id) => id
        )
    ).toHaveLength(0);
    expect(nextExpiry(expireBoard(later, received + 60000))).toBeUndefined();
});

test('an incomplete transfer search never claims no trains are available', () => {
    const board = {
        trains: [],
        groups: [],
        fetchedAt: received,
        connectionsFailed: true,
    };
    expect(scheduleNotice(board, true)).toBe('train.transfersIncomplete');
    expect(scheduleNotice(board, false)).toBe('train.transfersIncomplete');
    const recovered = { ...board, connectionsFailed: false };
    expect(scheduleNotice(recovered, true)).toBe('train.noTrainsAvailable');
    expect(scheduleNotice(recovered, false)).toBeNull();
});
