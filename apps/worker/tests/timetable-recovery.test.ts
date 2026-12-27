import { expect, spyOn, test } from 'bun:test';

import {
    ensureRouteTimetable,
    ensureStations,
    refreshStations,
    ensureTimetable,
    getCachedRouteTimetable,
    refreshTimetable,
    routeTimetableKey,
    timetableKey,
} from '../src/refresh';
import type { Env, TDXFullTimetable } from '../src/types';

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

function row(key: string, data: unknown[], fetchedAt: string) {
    return {
        key,
        data: JSON.stringify(data),
        last_modified: null,
        fetched_at: fetchedAt,
        storage_kind: 'inline',
        chunk_count: 0,
    };
}

function database(initialRows: ReturnType<typeof row>[]) {
    const rows = new Map(initialRows.map((value) => [value.key, value]));
    let writes = 0;
    const db = {
        prepare(query: string) {
            return {
                bind(...args: unknown[]) {
                    return {
                        query,
                        args,
                        async first() {
                            return rows.get(String(args[0])) ?? null;
                        },
                    };
                },
            };
        },
        async batch(statements: { query: string; args: unknown[] }[]) {
            for (const { query, args } of statements) {
                if (query.includes('insert into tdx_snapshots')) {
                    writes++;
                    rows.set(String(args[0]), {
                        ...row(String(args[0]), [], String(args[3])),
                        data: String(args[1]),
                    });
                }
            }
        },
    } as unknown as D1Database;
    return { env: { DB: db } as Env, rows, writes: () => writes };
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
