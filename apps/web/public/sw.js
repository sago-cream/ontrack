const STATIONS_CACHE = 'api-stations-cache';
const SCHEDULE_CACHE = 'api-schedule-cache-v2';
const KNOWN_CACHES = [STATIONS_CACHE, SCHEDULE_CACHE];
const SCHEDULE_TIMEOUT_MS = 3000;

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches
            .keys()
            .then((keys) =>
                Promise.all(
                    keys
                        .filter((key) => !KNOWN_CACHES.includes(key))
                        .map((key) => caches.delete(key))
                )
            )
    );
});

self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);

    if (event.request.method !== 'GET' || url.origin !== location.origin) {
        return;
    }

    if (url.pathname === '/api/stations') {
        event.respondWith(staleWhileRevalidate(event.request, STATIONS_CACHE));
        return;
    }

    if (url.pathname === '/api/schedule') {
        event.respondWith(networkFirst(event.request, SCHEDULE_CACHE));
    }
});

async function staleWhileRevalidate(request, cacheName) {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(request);
    const fresh = fetch(request).then((response) => {
        if (response.ok) {
            cache.put(request, response.clone());
        }
        return response;
    });

    return cached || fresh;
}

// Only overlapping requests need ordering. A newer successful response
// supersedes earlier requests for either view of the same route.
const pending = new Set();
const failedInvalidations = new Set();
let writes = Promise.resolve();

function routeKey(url) {
    const params = new URL(url).searchParams;
    return JSON.stringify(
        ['origin', 'dest', 'date'].map((key) => params.get(key))
    );
}

function today() {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(
        new Date()
    );
}

async function updateSchedule(request, response, cacheName, route) {
    const cache = await caches.open(cacheName);
    const date = today();
    const keys = await cache.keys();
    await Promise.all(
        keys
            .filter(
                (key) =>
                    routeKey(key.url) === route ||
                    new URL(key.url).searchParams.get('date') < date
            )
            .map((key) => cache.delete(key))
    );

    const params = new URL(request.url).searchParams;
    if (
        params.get('refreshLive') === '1' ||
        !params.get('date') ||
        params.get('date') < date ||
        /\bno-store\b/i.test(response.headers.get('Cache-Control') || '')
    )
        return;
    await cache.put(request, response.clone());
}

async function offlineSchedule(request, cacheName) {
    const params = new URL(request.url).searchParams;
    if (
        params.get('refreshLive') === '1' ||
        !params.get('date') ||
        params.get('date') < today()
    )
        return;
    await writes;
    const cache = await caches.open(cacheName);
    const cached = await cache.match(request);
    if (
        cached?.status !== 200 ||
        /\bno-store\b/i.test(cached.headers.get('Cache-Control') || '')
    )
        return;
    const data = await cached.json();
    if (
        data.connections?.failed ||
        data.meta?.scheduleCacheStatus === 'warming'
    )
        return;
    for (const rows of [
        data.trains,
        data.connections?.first,
        data.connections?.second,
    ]) {
        for (const row of rows ?? []) {
            delete row.delay;
            if (row.status === 'delayed' || row.status === 'on-time')
                row.status = 'unknown';
        }
    }
    if (data.meta) {
        data.meta.liveDataStatus = 'unavailable';
        data.meta.liveDataAgeSeconds = data.meta.liveDataFetchedAt = null;
    }
    return Response.json(data);
}

async function networkFirst(request, cacheName) {
    const token = {
        route: routeKey(request.url),
        superseded: false,
        reading: false,
    };
    pending.add(token);
    try {
        let response;
        try {
            response = await withTimeout(fetch(request), SCHEDULE_TIMEOUT_MS);
        } catch (error) {
            token.reading = true;
            const fallback = await offlineSchedule(request, cacheName).catch(
                () => null
            );
            if (
                fallback &&
                !token.superseded &&
                !failedInvalidations.has(token.route)
            )
                return fallback;
            throw error;
        }
        if (response.status === 200 && !token.superseded) {
            let earlier = true;
            for (const other of pending) {
                if (other === token) earlier = false;
                if (other.route === token.route && (earlier || other.reading))
                    other.superseded = true;
            }
            // Storage failure must never substitute a stale response for a fresh one.
            writes = writes
                .then(() =>
                    updateSchedule(request, response, cacheName, token.route)
                )
                .then(
                    () => failedInvalidations.delete(token.route),
                    () => failedInvalidations.add(token.route)
                );
            await writes;
        }
        return response;
    } finally {
        pending.delete(token);
    }
}

function withTimeout(promise, timeoutMs) {
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            setTimeout(
                () => reject(new Error('Request timed out.')),
                timeoutMs
            );
        }),
    ]);
}
