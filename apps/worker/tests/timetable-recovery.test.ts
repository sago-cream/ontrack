import { expect, setSystemTime, spyOn, test } from 'bun:test';

import worker from '../src/index';
import {
    ensureRouteTimetable,
    ensureStations,
    ensureTimetable,
    getCachedRouteTimetable,
    getRouteFares,
    getTaipeiDate,
    refreshDailySnapshots,
    refreshLiveBoard,
    refreshStations,
    refreshTimetable,
    routeFareKey,
    routeTimetableKey,
    timetableKey,
} from '../src/refresh';
import { getNextTaipeiDate } from '../src/time';
import type { Env, TDXFullTimetable } from '../src/types';

const stations = [
    { StationID: '1210', StationName: { Zh_tw: '新竹', En: 'Hsinchu' } },
];
const date = '2026-11-24';
const dailyKey = timetableKey(date);
const routeKey = routeTimetableKey(date, '1210', '1000');
const train: TDXFullTimetable = {
    TrainInfo: {
        TrainNo: '1234',
        TrainTypeName: { Zh_tw: '區間' },
        Direction: 0,
    },
    StopTimes: ['1210', '1000'].map((id) => ({
        StationID: id,
        StationName: { Zh_tw: id },
        DepartureTime: '10:00',
        ArrivalTime: '11:00',
    })),
};

function row(key: string, data: unknown, fetchedAt: string) {
    return {
        key,
        data: JSON.stringify(data),
        last_modified: null as string | null,
        fetched_at: fetchedAt,
        storage_kind: 'inline',
        chunk_count: 0,
    };
}

function database(
    initialRows: ReturnType<typeof row>[],
    beforePrewarm?: () => Promise<void>,
    beforeRouteWrite?: () => void
) {
    const rows = new Map(initialRows.map((value) => [value.key, value]));
    const reads: string[] = [];
    const payloadReads: string[] = [];
    let writes = 0;
    const db = {
        prepare(query: string) {
            return {
                bind(...args: unknown[]) {
                    return {
                        query,
                        args,
                        async all() {
                            if (!query.includes('from route_interest')) {
                                throw new Error(query);
                            }
                            await beforePrewarm?.();
                            return {
                                results: [
                                    { origin: '1210', dest: '1000' },
                                    { origin: '1000', dest: '1210' },
                                ],
                            };
                        },
                        async first() {
                            if (query.includes('storage_kind'))
                                payloadReads.push(String(args[0]));
                            reads.push(String(args[0]));
                            return rows.get(String(args[0])) ?? null;
                        },
                    };
                },
            };
        },
        async batch(statements: { query: string; args: unknown[] }[]) {
            for (const { query, args } of statements) {
                if (query.includes('insert into tdx_snapshots')) {
                    if (String(args[0]).startsWith('daily-timetable-od:'))
                        beforeRouteWrite?.();
                    writes++;
                    rows.set(String(args[0]), {
                        ...row(String(args[0]), [], String(args[3])),
                        data: String(args[1]),
                        last_modified: args[2] as string | null,
                    });
                }
            }
        },
    } as unknown as D1Database;
    return {
        env: { DB: db } as Env,
        rows,
        reads,
        payloadReads,
        writes: () => writes,
    };
}

test('an empty or unusable station response cannot overwrite the catalog', async () => {
    const existing = row(
        'stations',
        [{ id: '1000', name: '臺北', nameEn: 'Taipei' }],
        '2026-11-23T19:50:00Z'
    );
    const db = database([existing]);
    const fetch = spyOn(globalThis, 'fetch');
    try {
        for (const payload of [
            {},
            [],
            { Stations: [] },
            [{ StationID: '', StationName: { Zh_tw: '臺北' } }],
            [null],
            { Stations: [{ StationID: '1000', StationName: { Zh_tw: '  ' } }] },
        ]) {
            fetch.mockResolvedValueOnce(Response.json(payload));
            await expect(refreshStations(db.env)).rejects.toMatchObject({
                kind: 'invalid-response',
            });
        }
        expect(db.writes()).toBe(0);
        expect(db.rows.get('stations')).toEqual(existing);
        fetch.mockRejectedValue(new Error('offline'));
        expect(await ensureStations(db.env)).toEqual(JSON.parse(existing.data));
        const mixed = database([
            row(
                'stations',
                [null, ...JSON.parse(existing.data)],
                existing.fetched_at
            ),
        ]);
        expect(await ensureStations(mixed.env)).toEqual(
            JSON.parse(existing.data)
        );
        expect(mixed.writes()).toBe(0);
        const legacy = database([
            row(
                'stations',
                [
                    {
                        id: '1000',
                        name: '臺北',
                        nameEn: 42,
                        lat: 'bad',
                        lon: 121.5,
                    },
                ],
                existing.fetched_at
            ),
        ]);
        expect(
            JSON.parse(JSON.stringify(await ensureStations(legacy.env)))
        ).toEqual([{ id: '1000', name: '臺北', nameEn: '臺北', lon: 121.5 }]);
    } finally {
        fetch.mockRestore();
    }
});

for (const cached of [[], [{ id: '', name: '臺北' }], [null]]) {
    test(`repairs an unusable station cache and reuses the result: ${JSON.stringify(cached)}`, async () => {
        const db = database([row('stations', cached, '2026-11-23T19:50:00Z')]);
        const station = { StationID: '1000', StationName: { Zh_tw: '臺北' } };
        const fetch = spyOn(globalThis, 'fetch').mockResolvedValue(
            Response.json({ Stations: [station] })
        );
        try {
            const stations = await ensureStations(db.env);
            expect(stations).toMatchObject([
                { id: '1000', name: '臺北', nameEn: '臺北' },
            ]);
            expect(await ensureStations(db.env)).toEqual(stations);
            expect(fetch).toHaveBeenCalledTimes(1);
            expect(db.writes()).toBe(1);
        } finally {
            fetch.mockRestore();
        }
    });
}

for (const payload of [{ TrainTimetables: [] }, {}, { TrainTimetables: {} }]) {
    test(`rejects invalid national data without replacing a valid snapshot: ${JSON.stringify(payload)}`, async () => {
        const existing = row(dailyKey, [train], '2026-11-23T19:50:00.000Z');
        const db = database([existing]);
        const fetch = spyOn(globalThis, 'fetch').mockResolvedValue(
            Response.json(payload)
        );
        try {
            await expect(refreshTimetable(db.env, date)).rejects.toMatchObject({
                name: 'TDXServiceError',
                kind: 'invalid-response',
            });
            expect(db.rows.get(dailyKey)).toEqual(existing);
            expect(db.writes()).toBe(0);
        } finally {
            fetch.mockRestore();
        }
    });
}

test('does not report a poisoned empty route and daily snapshot as ready', async () => {
    const db = database([
        row(dailyKey, [], '2026-11-23T19:50:00.000Z'),
        row(routeKey, [], '2026-11-24T11:00:00.000Z'),
    ]);
    expect(await getCachedRouteTimetable(db.env, date, '1210', '1000')).toEqual(
        {
            timetables: [],
            cacheStatus: 'warming',
            snapshotFetchedAt: null,
        }
    );
    expect(db.writes()).toBe(0);
});

test('refetches an empty national snapshot and repairs its empty route', async () => {
    const db = database([
        row(dailyKey, [], '2026-11-23T19:50:00.000Z'),
        row(routeKey, [], '2026-11-24T11:00:00.000Z'),
    ]);
    const fetch = spyOn(globalThis, 'fetch').mockResolvedValue(
        Response.json({ TrainTimetables: [train] })
    );
    try {
        expect(
            await ensureRouteTimetable(db.env, date, '1210', '1000')
        ).toEqual([{ ...train, SuspendedStationNames: [] }]);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(
            (await getCachedRouteTimetable(db.env, date, '1210', '1000'))
                .timetables
        ).toEqual([{ ...train, SuspendedStationNames: [] }]);
        expect(JSON.parse(db.rows.get(dailyKey)!.data)).toEqual([train]);
    } finally {
        fetch.mockRestore();
    }
});

test('replaces an empty route when its daily source has recovered', async () => {
    const db = database([
        row(dailyKey, [train], '2026-11-24T11:10:00.000Z'),
        row(routeKey, [], '2026-11-24T11:00:00.000Z'),
    ]);
    expect(
        await getCachedRouteTimetable(db.env, date, '1210', '1000')
    ).toMatchObject({ timetables: [train], cacheStatus: 'derived' });
    expect(db.writes()).toBe(1);
});

test('keeps a genuinely empty route cached against a valid national source', async () => {
    const db = database([
        row(
            dailyKey,
            [{ ...train, StopTimes: [...train.StopTimes].reverse() }],
            '2026-11-24T10:00:00.000Z'
        ),
        row(routeKey, [], '2026-11-24T11:00:00.000Z'),
    ]);
    expect(
        await getCachedRouteTimetable(db.env, date, '1210', '1000')
    ).toMatchObject({ timetables: [], cacheStatus: 'hit' });
    expect(db.writes()).toBe(0);
});

test('continues serving a populated route if the national snapshot is empty', async () => {
    const db = database([
        row(dailyKey, [], '2026-11-24T11:00:00.000Z'),
        row(routeKey, [train], '2026-11-24T10:00:00.000Z'),
    ]);
    expect(
        await getCachedRouteTimetable(db.env, date, '1210', '1000')
    ).toMatchObject({ timetables: [train], cacheStatus: 'hit' });
});

test('reuses a populated national snapshot without an upstream call', async () => {
    const fetch = spyOn(globalThis, 'fetch').mockRejectedValue(
        new Error('Unexpected upstream call')
    );
    try {
        expect(
            await ensureTimetable(
                database([row(dailyKey, [train], '2026-11-24T10:00:00.000Z')])
                    .env,
                date
            )
        ).toEqual([train]);
        expect(fetch).not.toHaveBeenCalled();
    } finally {
        fetch.mockRestore();
    }
});

test('a mixed national response keeps valid services without caching malformed rows', async () => {
    const db = database([]);
    const upstream = spyOn(globalThis, 'fetch').mockResolvedValue(
        Response.json({
            TrainTimetables: [
                null,
                {},
                train,
                { ...train, StopTimes: [null, null] },
            ],
        })
    );
    try {
        expect(await refreshTimetable(db.env, date)).toEqual([train]);
        expect(JSON.parse(db.rows.get(dailyKey)!.data)).toEqual([train]);
    } finally {
        upstream.mockRestore();
    }
});

test('only observed nonnegative integer delays enter the live snapshot', async () => {
    const db = database([]);
    const upstream = spyOn(globalThis, 'fetch').mockResolvedValue(
        Response.json({
            TrainLiveBoards: [
                null,
                { TrainNo: '1', DelayTime: 0 },
                { TrainNo: '2', DelayTime: 5 },
                { TrainNo: '3' },
                { TrainNo: '4', DelayTime: null },
                { TrainNo: '5', DelayTime: -1 },
                { TrainNo: '6', DelayTime: '12' },
            ],
        })
    );
    try {
        expect(await refreshLiveBoard(db.env)).toEqual({
            delays: { 1: 0, 2: 5 },
        });
    } finally {
        upstream.mockRestore();
    }
});

test('malformed fare response does not replace the last usable snapshot', async () => {
    const key = routeFareKey('1210', '1000');
    const stored = [{ TrainType: 3, Fares: [{ Price: 133 }] }];
    const db = database([row(key, stored, '2020-01-01T00:00:00.000Z')]);
    const upstream = spyOn(globalThis, 'fetch').mockResolvedValue(
        Response.json({ ODFares: [null, {}] })
    );
    const log = spyOn(console, 'error').mockImplementation(() => {});
    try {
        expect(await getRouteFares(db.env, '1210', '1000')).toEqual(stored);
        expect(db.writes()).toBe(0);
    } finally {
        upstream.mockRestore();
        log.mockRestore();
    }
});

test('a transfer outage still serves cached direct trains and does not cache the failure', async () => {
    const now = new Date().toISOString();
    const tomorrow = getNextTaipeiDate();
    const db = database([
        row(
            'stations',
            [
                { id: '1210', name: '新竹', nameEn: 'Hsinchu' },
                { id: '1000', name: '臺北', nameEn: 'Taipei' },
            ],
            now
        ),
        row(routeTimetableKey(tomorrow, '1210', '1000'), [train], now),
        row(routeFareKey('1210', '1000'), [], now),
    ]);
    const upstream = spyOn(globalThis, 'fetch').mockRejectedValue(
        new Error('timed out')
    );
    const log = spyOn(console, 'error').mockImplementation(() => {});
    try {
        const response = await worker.fetch(
            new Request(
                `https://ontrack.test/api/schedule?origin=1210&dest=1000&date=${tomorrow}&connections=1`
            ),
            db.env,
            { waitUntil() {}, passThroughOnException() {}, props: undefined }
        );
        expect(response.status).toBe(200);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(await response.json()).toMatchObject({
            trains: [{ trainNo: '1234' }],
            connections: { first: [], second: [], failed: true },
        });
        expect(upstream).toHaveBeenCalledTimes(1);
    } finally {
        upstream.mockRestore();
        log.mockRestore();
    }
});
test('prewarms multiple routes with one persisted timetable read per date', async () => {
    const db = database([]);
    const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        if (String(url).includes('/Station?')) return Response.json(stations);
        const TrainNo = String(url).includes('/Today?') ? '1' : '2';
        return Response.json({
            TrainTimetables: [
                { ...train, TrainInfo: { ...train.TrainInfo, TrainNo } },
            ],
        });
    });
    // Make a second timestamp allocation observable even within one millisecond.
    const iso = Date.prototype.toISOString;
    let tick = Date.now();
    const clock = spyOn(Date.prototype, 'toISOString').mockImplementation(() =>
        iso.call(new Date(tick++))
    );
    try {
        await refreshDailySnapshots(db.env);
        const daily = [...db.rows.values()].filter(({ key }) =>
            key.startsWith('daily-timetable:')
        );
        expect(daily).toHaveLength(2);
        expect(
            db.reads.filter((key) => key.startsWith('daily-timetable:')).sort()
        ).toEqual(daily.map(({ key }) => key).sort());
        for (const source of daily) {
            const date = source.key.split(':')[1];
            const route = db.rows.get(routeTimetableKey(date, '1210', '1000'))!;
            expect(route.fetched_at).toBe(source.fetched_at);
            expect(JSON.parse(route.data)).toEqual([
                { ...JSON.parse(source.data)[0], SuspendedStationNames: [] },
            ]);
        }
    } finally {
        clock.mockRestore();
        fetch.mockRestore();
    }
});

for (const offset of [0, -100]) {
    test(`prewarm and later requests track the last committed timetable (clock delta ${offset} ms)`, async () => {
        let number = '1';
        const fetch = spyOn(globalThis, 'fetch').mockImplementation(
            async (url) =>
                String(url).includes('/Station?')
                    ? Response.json(stations)
                    : Response.json({
                          TrainTimetables: [
                              {
                                  ...train,
                                  TrainInfo: {
                                      ...train.TrainInfo,
                                      TrainNo: number,
                                  },
                              },
                          ],
                      })
        );
        const iso = Date.prototype.toISOString;
        let tick = Date.now();
        const clock = spyOn(Date.prototype, 'toISOString').mockImplementation(
            () => iso.call(new Date(tick))
        );
        const db = database([], async () => {
            number = '2';
            tick += offset;
            await refreshTimetable(db.env, day);
        });
        const day = getTaipeiDate();
        const key = routeTimetableKey(day, '1210', '1000');
        try {
            await refreshDailySnapshots(db.env);
            expect(
                JSON.parse(db.rows.get(key)!.data)[0].TrainInfo.TrainNo
            ).toBe('2');
            number = '3';
            tick += offset;
            await refreshTimetable(db.env, day);
            fetch.mockRejectedValue(new Error('offline'));
            const read = () =>
                getCachedRouteTimetable(db.env, day, '1210', '1000');
            expect((await read()).timetables[0].TrainInfo.TrainNo).toBe('3');
            expect((await read()).cacheStatus).toBe('hit');
            db.rows.delete(timetableKey(day));
            expect((await read()).timetables[0].TrainInfo.TrainNo).toBe('3');
        } finally {
            clock.mockRestore();
            fetch.mockRestore();
        }
    });
}

test('retries a chunked timetable replaced between header and chunk reads', async () => {
    let first = true;
    const db = {
        prepare(query: string) {
            return {
                bind(...args: unknown[]) {
                    return {
                        async first() {
                            if (args[0] === routeKey) return null;
                            const source = row(
                                dailyKey,
                                [train],
                                '2026-11-23T19:50:00.000Z'
                            );
                            if (!first)
                                return { ...source, last_modified: 'new' };
                            if (query.includes('storage_kind')) first = false;
                            return {
                                ...source,
                                storage_kind: 'chunked',
                                chunk_count: 2,
                                last_modified: 'old',
                            };
                        },
                        async all() {
                            expect(query).toContain('tdx_snapshot_chunks');
                            expect(args).toContain('old');
                            return { results: [] };
                        },
                    };
                },
            };
        },
        async batch() {},
    };
    expect(
        (
            await getCachedRouteTimetable(
                { DB: db } as unknown as Env,
                date,
                '1210',
                '1000'
            )
        ).timetables[0].TrainInfo.TrainNo
    ).toBe('1234');
});

for (const routeState of ['missing', 'empty', 'legacy']) {
    test(`transfer payload reads for a ${routeState} route`, async () => {
        const day = getNextTaipeiDate();
        const time = new Date().toISOString();
        const key = timetableKey(day);
        const empty = routeState === 'empty';
        const legacy = routeState === 'legacy';
        const source = empty
            ? { ...train, StopTimes: [...train.StopTimes].reverse() }
            : train;
        const db = database([
            row(
                'stations',
                [
                    { id: '1210', name: '新竹' },
                    { id: '1000', name: '臺北' },
                ],
                time
            ),
            { ...row(key, [source], time), last_modified: legacy ? null : 'A' },
            row(routeFareKey('1210', '1000'), [], time),
            ...(empty
                ? [
                      {
                          ...row(
                              routeTimetableKey(day, '1210', '1000'),
                              [],
                              time
                          ),
                          last_modified: 'A',
                      },
                  ]
                : []),
        ]);
        const response = await worker.fetch(
            new Request(
                `https://ontrack.test/api/schedule?origin=1210&dest=1000&date=${day}&connections=1`
            ),
            db.env,
            { waitUntil() {}, passThroughOnException() {}, props: undefined }
        );
        expect(await response.json()).toMatchObject({
            trains: empty ? [] : [{ trainNo: '1234' }],
            connections: { first: [], second: [] },
            meta: { scheduleCacheStatus: empty ? 'hit' : 'derived' },
        });
        expect(db.reads.filter((k) => k === key)).toHaveLength(3);
        expect(db.payloadReads.filter((k) => k === key)).toHaveLength(
            legacy ? 2 : 1
        );
    });
}

for (const outcome of [
    'replaced',
    'unavailable',
    'replaced after derivation',
]) {
    test(`transfer request when the national read is ${outcome}`, async () => {
        const day = getNextTaipeiDate();
        const time = new Date().toISOString();
        const route = row(
            routeTimetableKey(day, '1210', '1000'),
            [{ ...train, SuspendedStationNames: [] }],
            time
        );
        route.last_modified = 'A';
        const source = row(timetableKey(day), [train], time);
        source.last_modified = 'A';
        const db = database([
            row(
                'stations',
                [
                    { id: '1210', name: '新竹', nameEn: 'Hsinchu' },
                    { id: '1000', name: '臺北', nameEn: 'Taipei' },
                ],
                time
            ),
            route,
            source,
            row(routeFareKey('1210', '1000'), [], time),
        ]);
        const derived = outcome === 'replaced after derivation';
        if (derived) db.rows.delete(route.key);
        const read = db.rows.get.bind(db.rows);
        let reads = 0;
        const newer = derived
            ? time
            : new Date(Date.parse(time) + 1000).toISOString();
        db.rows.get = (key) => {
            if (key === source.key && ++reads === (derived ? 3 : 2)) {
                if (outcome === 'unavailable')
                    throw new Error('D1 read failed');
                const via = { ...train.StopTimes[0], StationID: '1020' };
                const next = row(
                    key,
                    [
                        {
                            TrainInfo: { ...train.TrainInfo, TrainNo: '101' },
                            StopTimes: [train.StopTimes[0], via],
                        },
                        {
                            TrainInfo: { ...train.TrainInfo, TrainNo: '102' },
                            StopTimes: [via, train.StopTimes[1]],
                        },
                        {
                            ...train,
                            TrainInfo: { ...train.TrainInfo, TrainNo: '5678' },
                        },
                    ],
                    newer
                );
                next.last_modified = 'B';
                db.rows.set(key, next);
            }
            return read(key);
        };
        const upstream = spyOn(globalThis, 'fetch').mockRejectedValue(
            new Error('unexpected upstream')
        );
        try {
            const response = await worker.fetch(
                new Request(
                    `https://ontrack.test/api/schedule?origin=1210&dest=1000&date=${day}&connections=1`
                ),
                db.env,
                {
                    waitUntil() {},
                    passThroughOnException() {},
                    props: undefined,
                }
            );
            expect(response.status).toBe(200);
            expect(reads).toBe(derived ? 4 : 2);
            expect(upstream).not.toHaveBeenCalled();
            const failed = outcome === 'unavailable';
            expect(await response.json()).toMatchObject({
                trains: [{ trainNo: failed ? '1234' : '5678' }],
                connections: failed
                    ? { failed: true }
                    : {
                          first: [{ trainNo: '101' }],
                          second: [{ trainNo: '102' }],
                      },
                meta: { scheduleSnapshotFetchedAt: failed ? time : newer },
            });
            if (failed)
                expect(response.headers.get('Cache-Control')).toBe('no-store');
        } finally {
            upstream.mockRestore();
        }
    });
}

test('daily refresh shares one token only within the credential binding and retries failure', async () => {
    const db = database([]);
    const env = {
        ...db.env,
        TDX_CLIENT_ID: 'fixture',
        TDX_CLIENT_SECRET: 'first',
    };
    const tokens: string[] = [];
    let fail = true;
    const upstream = spyOn(globalThis, 'fetch').mockImplementation(
        async (url, init) => {
            if (String(url).includes('/token')) {
                const secret = new URLSearchParams(String(init?.body)).get(
                    'client_secret'
                )!;
                tokens.push(secret);
                if (fail) return new Response('', { status: 503 });
                return Response.json({ access_token: secret });
            }
            expect(new Headers(init?.headers).get('Authorization')).toBe(
                'Bearer ' + env.TDX_CLIENT_SECRET
            );
            return String(url).includes('/Station?')
                ? Response.json(stations)
                : Response.json({ TrainTimetables: [train] });
        }
    );
    try {
        await expect(refreshDailySnapshots(env)).rejects.toThrow('token');
        fail = false;
        await refreshDailySnapshots(env);
        await refreshDailySnapshots(env);
        env.TDX_CLIENT_SECRET = 'rotated';
        await refreshDailySnapshots(env);
        expect(tokens).toEqual(['first', 'first', 'rotated']);
    } finally {
        upstream.mockRestore();
    }
});

test('a Today response crossing Taipei midnight cannot populate the previous date', async () => {
    const db = database([]);
    setSystemTime(new Date('2026-12-31T23:59:59+08:00'));
    const upstream = spyOn(globalThis, 'fetch').mockImplementation(async () => {
        setSystemTime(new Date('2027-01-01T00:00:01+08:00'));
        return Response.json({ TrainTimetables: [train] });
    });
    try {
        await expect(refreshTimetable(db.env)).rejects.toThrow('midnight');
        expect(db.rows.has(timetableKey('2026-12-31'))).toBe(false);
        await refreshTimetable(db.env);
        expect(db.rows.has(timetableKey('2027-01-01'))).toBe(true);
    } finally {
        upstream.mockRestore();
        setSystemTime();
    }
});

test('transfer reuse matches full rereads when route writes cross Taipei midnight', async () => {
    const before = '2026-12-31T23:59:59+08:00';
    const after = '2027-01-01T00:00:01+08:00';
    const day = '2026-12-31';
    const key = timetableKey(day);
    const stationRows = ['1210', '1000'].map((id) => ({ id, name: id }));
    const upstream = spyOn(globalThis, 'fetch').mockRejectedValue(
        new Error('offline')
    );
    async function compare(
        closed: boolean,
        cancelled: boolean,
        delay: number,
        replaced: boolean
    ) {
        async function request(version: string | null) {
            setSystemTime(new Date(before));
            const [start, end] = train.StopTimes.map((stop) => ({
                ...stop,
                SuspendedFlag: 0,
            }));
            const via = {
                ...start,
                StationID: '1020',
                ArrivalTime: '10:40',
                DepartureTime: '10:50',
                SuspendedFlag: Number(closed),
            };
            const direct = {
                StopTimes: [start, end],
                TrainInfo: {
                    ...train.TrainInfo,
                    SuspendedFlag: Number(cancelled),
                },
            };
            const first = {
                TrainInfo: { ...train.TrainInfo, TrainNo: '101' },
                StopTimes: [start, via],
            };
            const second = {
                TrainInfo: { ...train.TrainInfo, TrainNo: '102' },
                StopTimes: [via, end],
            };
            const source = {
                ...row(key, [direct, first, second], before),
                last_modified: version,
            };
            const db = database(
                [
                    row('stations', stationRows, before),
                    row(
                        'train-live-board',
                        { delays: { 1234: 15, 101: delay } },
                        before
                    ),
                    row(routeFareKey('1210', '1000'), [], before),
                    source,
                    row(timetableKey('2027-01-01'), [second], after),
                ],
                undefined,
                () => {
                    setSystemTime(new Date(after));
                    // A partial replacement drops the outbound leg at the same timestamp.
                    if (replaced)
                        db.rows.set(key, {
                            ...row(key, [direct, first], before),
                            last_modified: 'B',
                        });
                }
            );
            const response = await worker.fetch(
                new Request(
                    `https://ontrack.test/api/schedule?origin=1210&dest=1000&date=${day}&connections=1`
                ),
                db.env,
                {
                    waitUntil() {},
                    passThroughOnException() {},
                    props: undefined,
                }
            );
            expect(response.status).toBe(200);
            expect(getTaipeiDate()).toBe('2027-01-01');
            return response.json();
        }

        // Unversioned snapshots force an independent payload read.
        const reference = await request(null);
        const actual = await request('A');
        expect(actual).toEqual(reference);
        expect(actual).toMatchObject({
            date: day,
            trains: [
                {
                    trainNo: '1234',
                    status: cancelled ? 'cancelled' : 'delayed',
                },
            ],
            connections:
                closed || replaced
                    ? { first: [], second: [] }
                    : {
                          first: [{ trainNo: '101', delay }],
                          second: [{ trainNo: '102' }],
                      },
        });
    }
    try {
        for (const closed of [false, true])
            for (const cancelled of [false, true])
                for (const delay of [5, 6])
                    for (const replaced of [false, true])
                        await compare(closed, cancelled, delay, replaced);
        expect(upstream).not.toHaveBeenCalled();
    } finally {
        setSystemTime();
        upstream.mockRestore();
    }
});
