import { expect, spyOn, test } from 'bun:test';

import { transferMock, transferStations } from '../fixtures/storyFixtures';
import { groupCalls, rankedTrains } from '../transfers';
import type { ScheduleResponse } from '../types';
import { api } from './client';
import { loadConnections } from './connections';
import { normalizeSchedule } from './schedule';

const example = transferMock('fast');
const { origin, destination, date } = example;
function normalize(overrides: unknown) {
    return normalizeSchedule(
        { ...example, ...(overrides as Partial<ScheduleResponse>) },
        origin.id,
        destination.id,
        date
    );
}

test('rejects mismatched schedules and corrupt envelopes', () => {
    for (const data of [
        { date: '1999-01-01' },
        { origin: destination },
        { destination: origin },
        { trains: {} },
    ]) {
        expect(() => normalize(data)).toThrow();
    }
});
test('direct records with duplicate numbers, malformed times, missing delay and withdrawn service', () => {
    const [a, b] = example.trains;
    const schedule = normalize({
        trains: [
            null,
            {},
            a,
            b,
            { ...a, status: 'cancelled', departureTime: null },
            b,
            { ...b, trainNo: 'bad', arrivalTime: '--:--' },
        ],
        connections: undefined,
    });
    expect(schedule.trains.map((t) => t.trainNo)).toEqual([
        a.trainNo,
        b.trainNo,
    ]);
    expect(schedule.trains[0]).toMatchObject({
        status: 'cancelled',
        departureTime: '--:--',
    });
    expect(schedule.connections).toBeUndefined();
});
test('corrupt calls and optional fields cannot hide usable train pairs or alter prices', () => {
    const { first, second } = example.connections!;
    const result = normalize({
        trains: [{ ...example.trains[0], price: '400', delay: '10' }],
        connections: {
            first: [
                null,
                {},
                {
                    ...first[0],
                    stopIds: {},
                    calls: [
                        null,
                        {},
                        [],
                        [origin.id, '09:55'],
                        [destination.id, '09:55'],
                        ...first[0].calls,
                    ],
                },
            ],
            second,
        },
        journeyFares: { km: -4, local: '20', express: null },
    });
    expect(result.trains[0].price).toBeNull();
    expect(result.trains[0].delay).toBeUndefined();
    expect(result.journeyFares?.local).toBeUndefined();
    const rows = rankedTrains(
        [],
        groupCalls(result),
        '09:41',
        'departure',
        false,
        5,
        (id) => id
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].transfer?.first.stopIds).toBeUndefined();
    expect(rows[0].transfer?.viaId).toBe('1020');
    expect(rows[0].price).toBe(502);
    expect(
        groupCalls(normalize({ connections: { first: {}, second: null } }))
    ).toEqual([]);
});
test('overlapping schedule requests share the body read and isolate connection requests', async () => {
    let finish!: (s: ScheduleResponse) => void;
    const body = new Promise<ScheduleResponse>((resolve) => {
        finish = resolve;
    });
    const spy = spyOn(globalThis, 'fetch').mockResolvedValue({
        status: 200,
        ok: true,
        json: () => body,
    } as Response);
    try {
        const fetchRoute = (connections = false) =>
            api.getSchedule(origin.id, destination.id, date, { connections });
        const direct = fetchRoute();
        await Bun.sleep(1);
        const same = fetchRoute();
        const transfer = fetchRoute(true);
        finish(example);
        await Promise.all([direct, same, transfer]);
        expect(spy).toHaveBeenCalledTimes(2);
        await fetchRoute();
        expect(spy).toHaveBeenCalledTimes(3);
    } finally {
        spy.mockRestore();
    }
});

test('cancelled connection legs are not reclassified as running when delay is zero', () => {
    const { first, second } = example.connections!;
    for (const cancellation of [
        { status: 'cancelled' },
        { suspension: 'full' },
        { suspension: 'destination-stop' },
    ]) {
        const data = normalize({
            connections: { first: [{ ...first[0], ...cancellation }], second },
        });
        expect(groupCalls(data).every((g) => !g.first.length)).toBe(true);
    }
});

test('connection outages preserve direct routes and do not fan out into legacy probes', async () => {
    const fetch = spyOn(api, 'getSchedule').mockRejectedValue(
        new Error('Unexpected legacy probe')
    );
    try {
        const data = normalize({
            connections: { first: [], second: [], failed: true },
        });
        expect(data.trains).toHaveLength(example.trains.length);
        expect(await loadConnections(data, transferStations)).toEqual({
            groups: [],
            failed: true,
        });
        expect(fetch).not.toHaveBeenCalled();
    } finally {
        fetch.mockRestore();
    }
});

test('legacy fallback isolates unavailable pairs and reports warming while preserving complete alternatives', async () => {
    const fetch = spyOn(api, 'getSchedule').mockImplementation(
        async (from, to) => {
            if (from === '1210') throw new Error('failed');
            return {
                ...example,
                meta:
                    to === '1020'
                        ? {
                              scheduleCacheStatus: 'warming',
                              scheduleSnapshotFetchedAt: null,
                              liveDataStatus: 'unavailable',
                              liveDataFetchedAt: null,
                              liveDataAgeSeconds: null,
                          }
                        : undefined,
            };
        }
    );
    try {
        const legacy = normalize({ connections: undefined });
        const result = await loadConnections(
            legacy,
            [...transferStations, ...transferStations].filter((s) =>
                ['1000', '1020', '1210', '3300'].includes(s.id)
            )
        );
        expect(fetch).toHaveBeenCalledTimes(4);
        expect(result).toMatchObject({
            warming: true,
            limited: true,
            failed: true,
        });
        expect(result.groups.map((g) => g.id)).toEqual(['1020']);
    } finally {
        fetch.mockRestore();
    }
});

test('zero published fares cannot override usable distance and direct local fare data', () => {
    const schedule = normalize({
        journeyFares: { km: 164, local: 0, express: 0 },
    });
    expect(schedule.journeyFares).toEqual({
        km: 164,
        local: undefined,
        express: undefined,
    });
});
