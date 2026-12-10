import { config } from './core';

type Train = {
    trainType?: string;
    status?: string;
    suspension?: string;
    departureTime?: string;
    arrivalTime?: string;
};
export function boardable(train: Train) {
    return (
        train.status !== 'cancelled' &&
        !['full', 'origin-stop', 'destination-stop'].includes(
            train.suspension || ''
        ) &&
        /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(train.departureTime || '') &&
        /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(train.arrivalTime || '')
    );
}
export async function smoke(
    sourceSha: string,
    origin = config.origin,
    transport: typeof fetch = fetch,
    sleep: (ms: number) => Promise<unknown> = Bun.sleep
) {
    if (!/^[a-f0-9]{40}$/.test(sourceSha) || !origin.startsWith('https://'))
        throw new Error('Invalid smoke-test target.');
    const get = (path: string, headers: Record<string, string> = {}) =>
        transport(origin + path, {
            headers,
            redirect: 'error',
            signal: AbortSignal.timeout(30000),
        });
    let matches = false;
    for (let attempt = 0; attempt < 12; attempt++) {
        const version = await get('/api/version');
        if (
            version.ok &&
            ((await version.json()) as { sourceSha: string }).sourceSha ===
                sourceSha
        ) {
            matches = true;
            break;
        }
        await sleep(2500);
    }
    if (!matches)
        throw new Error('Deployed source SHA does not match the candidate.');
    const stations = await get('/api/stations', {
        Origin: 'https://localhost',
    });
    const stationData = stations.ok ? await stations.json() : null;
    if (
        !stations.ok ||
        stations.headers.get('Access-Control-Allow-Origin') !==
            'https://localhost' ||
        !Array.isArray(stationData) ||
        stationData.length === 0
    )
        throw new Error('Stations or Android CORS smoke check failed.');
    const page = await get('/');
    if (!page.ok || !(await page.text()).includes('OnTrack'))
        throw new Error('Web asset smoke check failed.');
    const date = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Taipei',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date());
    for (const [from, to] of [
        ['1210', '1000'],
        ['1210', '1194'],
        ['1210', '1193'],
        ['3300', '1000'],
    ]) {
        let recovered = false;
        for (let attempt = 0; attempt < 30; attempt++) {
            const response = await get(
                `/api/schedule?origin=${from}&dest=${to}&date=${date}`,
                { 'User-Agent': 'OnTrack-release-check/1.0' }
            );
            if (response.status === 202) {
                await sleep(10000);
                continue;
            }
            if (!response.ok)
                throw new Error(
                    `Schedule smoke check failed for ${from}→${to} (HTTP ${response.status}).`
                );
            const data = (await response.json()) as { trains?: Train[] };
            if (!Array.isArray(data.trains) || !data.trains.some(boardable))
                throw new Error(`No boardable trains for ${from}→${to}.`);
            if (
                to === '1194' &&
                !data.trains.some(
                    (t) => boardable(t) && t.trainType?.includes('區間')
                )
            )
                throw new Error(
                    'Expected local trains are missing from the Liujia route.'
                );
            recovered = true;
            console.log(
                `Schedule ${from}→${to}: ${data.trains.length} trains; eligible service present.`
            );
            break;
        }
        if (!recovered)
            throw new Error(`Warming did not recover for ${from}→${to}.`);
    }
}
