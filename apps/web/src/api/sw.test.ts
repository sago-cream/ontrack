import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const source = readFileSync(
    new URL('../../public/sw.js', import.meta.url),
    'utf8'
);
const origin = 'https://ontrack.test';
const day = '2099-02-01';
const route = origin + '/api/schedule?origin=1210&dest=1000&date=' + day;
const response = (id: string, init?: ResponseInit) =>
    Response.json(
        {
            date: day,
            trains: [{ trainNo: id, status: 'delayed', delay: 5 }],
            connections: { first: [{ delay: 3 }], second: [] },
        },
        init
    );

function setup() {
    const entries = new Map<string, Response>();
    const cache = {
        keys: async () => Array.from(entries.keys(), (key) => new Request(key)),
        delete: async (r: Request) => entries.delete(r.url),
        match: async (r: Request) => entries.get(r.url)?.clone(),
        put: async (r: Request, res: Response) => {
            entries.set(r.url, res);
        },
    };
    type Event = {
        request: Request;
        respondWith: (result: Promise<Response>) => void;
    };
    let handle!: (event: Event) => void;
    const io = {
        open: async () => cache,
        fetch: async (): Promise<Response> => {
            throw new Error('offline');
        },
    };
    new Function('self', 'caches', 'fetch', 'location', 'setTimeout', source)(
        {
            addEventListener(name: string, fn: typeof handle) {
                if (name === 'fetch') handle = fn;
            },
        },
        io,
        () => io.fetch(),
        { origin },
        () => {}
    );
    function request(url = route) {
        let result!: Promise<Response>;
        handle({
            request: new Request(url),
            respondWith(value) {
                result = value;
            },
        });
        return result;
    }
    return { io, cache, entries, request };
}

for (const failure of ['open', 'put', 'quota', 'match']) {
    test('fresh schedule survives cache failure: ' + failure, async () => {
        const { io, cache, entries, request } = setup();
        if (failure !== 'put') entries.set(route, response('old'));
        io.fetch = async () => response('new');
        const reject = async () => {
            throw new DOMException('full', 'QuotaExceededError');
        };
        if (failure === 'open') io.open = reject;
        else cache.put = reject;
        if (failure === 'match') cache.match = reject;
        expect((await (await request()).json()).trains[0].trainNo).toBe('new');
    });
}

test('offline retains scheduled times without live predictions and prunes past dates', async () => {
    const { entries, io, request } = setup();
    entries.set(route.replace(day, '2020-01-01'), response('past'));
    io.fetch = async () => response('new');
    await request();
    expect(entries.size).toBe(1);
    io.fetch = async () => {
        throw new Error('offline');
    };
    const data = await (await request()).json();
    expect(data.trains[0]).toEqual({ trainNo: 'new', status: 'unknown' });
    expect(data.connections.first[0].delay).toBeUndefined();
});

test('manual correction invalidates both variants even when an older response arrives last', async () => {
    const { entries, io, request } = setup();
    entries.set(route, response('old'));
    entries.set(route + '&connections=1', response('old'));
    let resolve!: (res: Response) => void;
    const pending = new Promise<Response>((done) => {
        resolve = done;
    });
    io.fetch = () => pending;
    const slow = request();
    await Promise.resolve();
    io.fetch = async () =>
        response('manual', { headers: { 'Cache-Control': 'no-store' } });
    await request(route + '&refreshLive=1');
    resolve(response('old'));
    await slow;
    expect(entries.size).toBe(0);
});

test('warming preserves fallback but a non-storable complete HTTP response invalidates it', async () => {
    const { entries, io, request } = setup();
    entries.set(route, response('old'));
    io.fetch = async () => response('warming', { status: 202 });
    await request();
    expect(entries.size).toBe(1);
    io.fetch = async () =>
        response('partial', { headers: { 'Cache-Control': 'no-store' } });
    await request();
    expect(entries.size).toBe(0);
});

test('failed cache lookup preserves the network error', async () => {
    const { cache, request } = setup();
    cache.match = async () => {
        throw new Error('unreadable');
    };
    await expect(request()).rejects.toThrow('offline');
});

test('an ordinary cancellation replaces the old schedule for offline searches', async () => {
    const { entries, io, request } = setup();
    entries.set(route, response('old'));
    io.fetch = async () =>
        Response.json({ trains: [{ trainNo: 'old', status: 'cancelled' }] });
    await request();
    io.fetch = async () => {
        throw new Error('offline');
    };
    expect(await (await request()).json()).toEqual({
        trains: [{ trainNo: 'old', status: 'cancelled' }],
    });
});

test('a correction supersedes a fallback already being read', async () => {
    const { cache, io, request } = setup();
    let finish!: (r: Response) => void;
    let started!: () => void;
    const reading = new Promise<void>((done) => {
        started = done;
    });
    cache.match = async () =>
        new Promise<Response>((done) => {
            finish = done;
            started();
        });
    const slow = request();
    await reading;
    io.fetch = async () => response('corrected');
    await request(route + '&refreshLive=1');
    finish(response('old'));
    await expect(slow).rejects.toThrow('offline');
});

test('failed invalidation blocks later fallback until a successful replacement', async () => {
    const { entries, io, request } = setup();
    entries.set(route, response('old'));
    const open = io.open;
    io.open = async () => {
        throw new Error('unavailable');
    };
    io.fetch = async () => response('corrected');
    await request(route + '&refreshLive=1');
    io.open = open;
    io.fetch = async () => {
        throw new Error('offline');
    };
    await expect(request()).rejects.toThrow('offline');
    io.fetch = async () => response('new');
    await request();
    io.fetch = async () => {
        throw new Error('offline');
    };
    expect((await (await request()).json()).trains[0].trainNo).toBe('new');
});

test('a pending manual correction invalidates a later offline read', async () => {
    const { cache, io, request } = setup();
    let finish!: (r: Response) => void;
    let started!: () => void;
    const reading = new Promise<void>((done) => {
        started = done;
    });
    cache.match = async () =>
        new Promise<Response>((done) => {
            finish = done;
            started();
        });
    io.fetch = async () => {
        await reading;
        return response('corrected');
    };
    const correction = request(route + '&refreshLive=1');
    io.fetch = async () => {
        throw new Error('offline');
    };
    const slow = request();
    await correction;
    finish(response('old'));
    await expect(slow).rejects.toThrow('offline');
});
