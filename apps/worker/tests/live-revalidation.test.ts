import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';

import { LIVE_BOARD_KEY, refreshLiveBoard } from '../src/refresh';
import type { Env } from '../src/types';

test.each(['unchanged', 'replaced', 'deleted'])(
    '304 validates only the requested live board (%s)',
    async (state) => {
        const db = new Database(':memory:');
        const original = globalThis.fetch;
        const old = '2026-12-01T00:00:00.000Z';
        const replacement = '2026-12-01T00:01:00.000Z';
        const env = {
            DB: {
                prepare(sql: string) {
                    return {
                        bind(...values: string[]) {
                            return {
                                first: () => db.query(sql).get(...values),
                                run: () => ({
                                    meta: db.query(sql).run(...values),
                                }),
                            };
                        },
                    };
                },
                batch: (statements: { run: () => unknown }[]) =>
                    statements.map((statement) => statement.run()),
            },
        } as unknown as Env;
        try {
            db.run(
                'create table tdx_snapshots(key primary key,data,last_modified,fetched_at,updated_at,storage_kind,chunk_count)'
            );
            db.run('create table tdx_snapshot_chunks(snapshot_key)');
            db.run(
                "insert into tdx_snapshots values(?, ?, 'v1', ?, null, 'inline',0)",
                [LIVE_BOARD_KEY, JSON.stringify({ delays: { 125: 12 } }), old]
            );
            globalThis.fetch = (async (_url, init) => {
                expect(
                    new Headers(init?.headers).get('If-Modified-Since')
                ).toBe('v1');
                if (state === 'replaced')
                    db.run(
                        "update tdx_snapshots set data=?,last_modified='v2',fetched_at=?",
                        [JSON.stringify({ delays: { 125: 0 } }), replacement]
                    );
                if (state === 'deleted') db.run('delete from tdx_snapshots');
                return new Response(null, { status: 304 });
            }) as typeof fetch;
            if (state === 'deleted') {
                await expect(refreshLiveBoard(env)).rejects.toThrow(
                    'disappeared'
                );
                expect(
                    db.query('select * from tdx_snapshots').get()
                ).toBeNull();
            } else {
                const result = await refreshLiveBoard(env);
                const row = db.query('select * from tdx_snapshots').get() as {
                    data: string;
                    fetched_at: string;
                    last_modified: string;
                };
                expect(result.delays['125']).toBe(
                    state === 'replaced' ? 0 : 12
                );
                expect(JSON.parse(row.data)).toEqual(result);
                expect(row.last_modified).toBe(
                    state === 'replaced' ? 'v2' : 'v1'
                );
                if (state === 'replaced')
                    expect(row.fetched_at).toBe(replacement);
                else expect(row.fetched_at).not.toBe(old);
            }
        } finally {
            globalThis.fetch = original;
            db.close();
        }
    }
);
