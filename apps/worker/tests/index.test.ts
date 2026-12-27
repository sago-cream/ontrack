import { describe, expect, setSystemTime, spyOn, test } from 'bun:test';

import worker, { shouldRefreshLiveBoardForCron } from '../src/index';
import { TDXServiceError } from '../src/tdx';
import type { Env, Station } from '../src/types';

const CATALOG_STATIONS: Station[] = [
    { id: '1000', name: '臺北', nameEn: 'Taipei' },
    { id: '1020', name: '板橋', nameEn: 'Banqiao' },
];

interface D1TouchState {
    batchCalls: number;
    execCalls: number;
    prepareCalls: number;
    preparedQueries: string[];
}

function createContext() {
    const waitUntilCalls: Promise<unknown>[] = [];
    const ctx: ExecutionContext = {
        waitUntil(promise: Promise<unknown>) {
            waitUntilCalls.push(promise);
        },
        passThroughOnException() {},
        props: undefined,
    };

    return { ctx, waitUntilCalls };
}

function createAssets(): Fetcher {
    return {
        fetch: async () => new Response(null, { status: 404 }),
    } as unknown as Fetcher;
}

function createLegalPageAssets(): Fetcher {
    return {
        fetch: async () =>
            new Response('<h1>Legal Notices</h1>', {
                headers: { 'Content-Type': 'text/html' },
            }),
    } as unknown as Fetcher;
}

function createScheduleRequest(query: string) {
    return new Request(`https://ontrack.test/api/schedule?${query}`);
}

function createThrowingDatabase() {
    const state: D1TouchState = {
        batchCalls: 0,
        execCalls: 0,
        prepareCalls: 0,
        preparedQueries: [],
    };
    const db = {
        prepare(query: string) {
            state.prepareCalls += 1;
            state.preparedQueries.push(query);
            throw new Error('D1 should not be touched');
        },
        batch() {
            state.batchCalls += 1;
            throw new Error('D1 batch should not be touched');
        },
        exec() {
            state.execCalls += 1;
            throw new Error('D1 exec should not be touched');
        },
    } as unknown as D1Database;

    return { db, state };
}

function createStationSnapshotRow() {
    return {
        key: 'stations',
        data: JSON.stringify(CATALOG_STATIONS),
        last_modified: null,
        fetched_at: '2026-07-04T00:00:00.000Z',
        storage_kind: 'inline',
        chunk_count: 0,
    };
}

function createStatement(
    query: string,
    state: D1TouchState
): D1PreparedStatement {
    let boundValues: unknown[] = [];
    const statement = {
        bind(...values: unknown[]) {
            boundValues = values;
            return statement;
        },
        async first<T = Record<string, unknown>>(): Promise<T | null> {
            if (
                query.includes('from tdx_snapshots') &&
                boundValues[0] === 'stations'
            ) {
                return createStationSnapshotRow() as T;
            }

            throw new Error('Unexpected D1 read');
        },
        async all() {
            throw new Error('Unexpected D1 all call');
        },
        async run() {
            state.batchCalls += 1;
            throw new Error('Unexpected D1 write');
        },
        async raw() {
            throw new Error('Unexpected D1 raw call');
        },
    };

    return statement as unknown as D1PreparedStatement;
}

function createStationSnapshotDatabase() {
    const state: D1TouchState = {
        batchCalls: 0,
        execCalls: 0,
        prepareCalls: 0,
        preparedQueries: [],
    };
    const db = {
        prepare(query: string) {
            state.prepareCalls += 1;
            state.preparedQueries.push(query);
            return createStatement(query, state);
        },
        batch() {
            state.batchCalls += 1;
            throw new Error('Unexpected D1 batch write');
        },
        exec() {
            state.execCalls += 1;
            throw new Error('Unexpected D1 exec call');
        },
    } as unknown as D1Database;

    return { db, state };
}

function createEnv(db: D1Database): Env {
    return {
        ASSETS: createAssets(),
        DB: db,
    };
}

describe('public document routes', () => {
    test('reports deployed release provenance without touching D1', async () => {
        const { db, state } = createThrowingDatabase();
        const { ctx } = createContext();
        const response = await worker.fetch(
            new Request('https://ontrack.test/api/version'),
            { ...createEnv(db), RELEASE_SHA: 'a'.repeat(40) },
            ctx
        );
        expect(response.status).toBe(200);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(await response.json()).toEqual({ sourceSha: 'a'.repeat(40) });
        expect(state.prepareCalls).toBe(0);
    });
    test('serves the legal notice through static assets', async () => {
        const { db } = createThrowingDatabase();
        const env = {
            ...createEnv(db),
            ASSETS: createLegalPageAssets(),
        };
        const { ctx } = createContext();

        const response = await worker.fetch(
            new Request('https://ontrack.test/docs/legal'),
            env,
            ctx
        );

        expect(response.status).toBe(200);
        expect(await response.text()).toContain('Legal Notices');
    });
});

describe('schedule API policy', () => {
    test('rejects impossible dates before touching D1 or background work', async () => {
        const { ctx, waitUntilCalls } = createContext();
        const { db, state } = createThrowingDatabase();
        const response = await worker.fetch(
            createScheduleRequest('origin=1000&dest=1020&date=2026-02-31'),
            createEnv(db),
            ctx
        );

        expect(response.status).toBe(400);
        expect(state.prepareCalls).toBe(0);
        expect(state.batchCalls).toBe(0);
        expect(state.execCalls).toBe(0);
        expect(waitUntilCalls).toHaveLength(0);
    });

    test('rejects malformed station IDs before touching D1 or background work', async () => {
        const { ctx, waitUntilCalls } = createContext();
        const { db, state } = createThrowingDatabase();
        const response = await worker.fetch(
            createScheduleRequest('origin=../1000&dest=1020'),
            createEnv(db),
            ctx
        );

        expect(response.status).toBe(400);
        expect(state.prepareCalls).toBe(0);
        expect(state.batchCalls).toBe(0);
        expect(state.execCalls).toBe(0);
        expect(waitUntilCalls).toHaveLength(0);
    });

    test('rejects unknown station IDs before route writes or background work', async () => {
        const { ctx, waitUntilCalls } = createContext();
        const { db, state } = createStationSnapshotDatabase();
        const response = await worker.fetch(
            createScheduleRequest('origin=FAKE-1&dest=1020'),
            createEnv(db),
            ctx
        );

        expect(response.status).toBe(400);
        expect(state.prepareCalls).toBe(1);
        expect(state.batchCalls).toBe(0);
        expect(state.execCalls).toBe(0);
        expect(waitUntilCalls).toHaveLength(0);
    });
});

describe('asynchronous API failures', () => {
    const failures = [
        {
            error: new Error('private database details'),
            code: 'service_unavailable',
        },
        {
            error: new TDXServiceError(
                'capacity',
                429,
                'private quota details'
            ),
            code: 'service_capacity',
        },
        {
            error: new TDXServiceError(
                'upstream',
                502,
                'private upstream details'
            ),
            code: 'upstream_unavailable',
        },
    ];

    for (const path of [
        '/api/stations',
        '/api/schedule?origin=1000&dest=1020',
        '/api/refresh',
    ]) {
        for (const { error, code } of failures) {
            test(`${path} returns JSON for ${code}`, async () => {
                const errorLog = spyOn(console, 'error').mockImplementation(
                    () => {}
                );
                const upstream = spyOn(globalThis, 'fetch').mockRejectedValue(
                    error
                );
                const db = {
                    prepare() {
                        return {
                            bind() {
                                return this;
                            },
                            async first() {
                                throw error;
                            },
                        };
                    },
                    async batch() {
                        throw error;
                    },
                } as unknown as D1Database;
                const { ctx } = createContext();

                try {
                    const response = await worker.fetch(
                        new Request(`https://ontrack.test${path}`, {
                            headers: {
                                'Origin': 'https://localhost',
                                'X-Request-ID': 'failure-test',
                                'Authorization': 'Bearer test-refresh-secret',
                            },
                        }),
                        {
                            ...createEnv(db),
                            REFRESH_SECRET: 'test-refresh-secret',
                        },
                        ctx
                    );

                    expect(response.status).toBe(503);
                    expect(response.headers.get('Content-Type')).toBe(
                        'application/json; charset=utf-8'
                    );
                    expect(
                        response.headers.get('Access-Control-Allow-Origin')
                    ).toBe('https://localhost');
                    expect(response.headers.get('X-Content-Type-Options')).toBe(
                        'nosniff'
                    );
                    const body = await response.text();
                    expect(JSON.parse(body).error).toMatchObject({
                        code,
                        requestId: 'failure-test',
                    });
                    expect(body).not.toContain(error.message);
                    expect(errorLog).toHaveBeenCalledTimes(1);
                    expect(
                        JSON.parse(String(errorLog.mock.calls[0][0]))
                    ).toMatchObject({
                        event: 'worker_api_error',
                        path: path.split('?')[0],
                        requestId: 'failure-test',
                    });
                } finally {
                    upstream.mockRestore();
                    errorLog.mockRestore();
                }
            });
        }
    }
});

describe('Android API access', () => {
    test('allows the bundled origin through GET validation and exposes errors', async () => {
        const { db } = createThrowingDatabase();
        const { ctx } = createContext();
        const response = await worker.fetch(
            new Request(
                'https://ontrack.test/api/schedule?origin=bad!&dest=1020',
                {
                    headers: { Origin: 'https://localhost' },
                }
            ),
            createEnv(db),
            ctx
        );
        expect(response.status).toBe(400);
        expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
            'https://localhost'
        );
    });

    test('allows GET preflight for the bundled origin', async () => {
        const { db } = createThrowingDatabase();
        const { ctx } = createContext();
        const response = await worker.fetch(
            new Request('https://ontrack.test/api/stations', {
                method: 'OPTIONS',
                headers: {
                    'Origin': 'https://localhost',
                    'Access-Control-Request-Method': 'GET',
                },
            }),
            createEnv(db),
            ctx
        );
        expect(response.status).toBe(204);
        expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
            'https://localhost'
        );
    });

    for (const origin of [
        'http://localhost',
        'https://localhost:1234',
        'https://localhost.example.com',
    ]) {
        test(`rejects unlisted origin ${origin}`, async () => {
            const { db, state } = createThrowingDatabase();
            const { ctx } = createContext();
            const response = await worker.fetch(
                new Request('https://ontrack.test/api/stations', {
                    headers: { Origin: origin },
                }),
                createEnv(db),
                ctx
            );
            expect(response.status).toBe(403);
            expect(response.headers.has('Access-Control-Allow-Origin')).toBe(
                false
            );
            expect(state.prepareCalls).toBe(0);
        });
    }
});

test('live refresh follows Taipei weekday and weekend windows', () => {
    const due = (time: string) =>
        shouldRefreshLiveBoardForCron(new Date(time + '+08:00'));

    expect(due('2026-07-06T07:10')).toBeTrue();
    expect(due('2026-07-06T17:20')).toBeTrue();
    expect(due('2026-07-06T14:10')).toBeFalse();
    expect(due('2026-07-06T14:30')).toBeTrue();
    expect(due('2026-07-04T07:30')).toBeFalse();
    expect(due('2026-07-04T08:00')).toBeTrue();
    expect(due('2026-07-04T17:10')).toBeFalse();
    expect(due('2026-07-04T17:30')).toBeTrue();
});

test('scheduled refresh uses the scheduled Taipei hour for demand and the actual call day for budget', async () => {
    const hours: number[] = [];
    const budgets: unknown[][] = [];
    const env = {
        DB: {
            prepare(sql: string) {
                return {
                    bind(...args: unknown[]) {
                        return {
                            async first() {
                                if (!sql.includes('route_time_interest'))
                                    return null;
                                if (sql.includes('taipei_hour'))
                                    hours.push(Number(args[0]));
                                return { present: 1 };
                            },
                            async run() {
                                budgets.push(args);
                                return { meta: { changes: 0 } };
                            },
                        };
                    },
                };
            },
        },
    } as unknown as Env;
    const fetch = spyOn(globalThis, 'fetch').mockRejectedValue(
        new Error('unexpected network')
    );
    try {
        for (const at of [
            '2026-07-05T23:00',
            '2026-07-06T00:00',
            '2026-07-06T07:10',
            '2026-07-06T14:10',
        ]) {
            setSystemTime(
                new Date(
                    at === '2026-07-05T23:00'
                        ? '2026-07-06T00:01+08:00'
                        : at + '+08:00'
                )
            );
            const { ctx, waitUntilCalls } = createContext();
            await worker.scheduled(
                {
                    cron: '*/10 * * * *',
                    scheduledTime: Date.parse(at + '+08:00'),
                } as ScheduledController,
                env,
                ctx
            );
            await Promise.all(waitUntilCalls);
        }
        expect(hours).toEqual([23, 0, 7]);
        expect(budgets.map((args) => args[0])).toEqual([
            'live-board:background:2026-07-06',
            'live-board:background:2026-07-06',
            'live-board:background:2026-07-06',
        ]);
        expect(fetch).not.toHaveBeenCalled();
    } finally {
        setSystemTime();
        fetch.mockRestore();
    }
});
