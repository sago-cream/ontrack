import {
    getSnapshot,
    getSnapshotVersion,
    getTopRouteInterests,
    hasAnyRecentRouteTimeInterest,
    hasRecentRelatedRouteTimeInterest,
    hasRecentRouteTimeInterest,
    pruneSnapshots,
    reserveLiveRefreshCall,
    revalidateSnapshot,
    upsertSnapshot,
} from './d1';
import {
    isValidStationId,
    MANUAL_LIVE_REFRESH_CLIENT_DAILY_LIMIT,
} from './policy';
import {
    fetchTDX,
    fetchTDXWithCache,
    getAccessToken,
    TDXServiceError,
} from './tdx';
import {
    getLookbackIso,
    getNextTaipeiDate,
    getTaipeiDate,
    getTaipeiHour,
    isTaipeiWeekend,
} from './time';
import type {
    DelaySnapshot,
    Env,
    ScheduleCacheStatus,
    Snapshot,
    Station,
    TDXFullTimetable,
    TDXODFare,
    TDXODFareResponse,
    TDXStation,
    TDXTimetableResponse,
} from './types';

export { getTaipeiDate } from './time';

export const STATIONS_KEY = 'stations';
export const LIVE_BOARD_KEY = 'train-live-board';
const ROUTE_TIMETABLE_RETENTION_DAYS = 2;
const FULL_TIMETABLE_RETENTION_DAYS = 2;
const POPULAR_ROUTE_PREWARM_LIMIT = 12;
const LIVE_BOARD_DEMAND_LOOKBACK_DAYS = 30;
const ROUTE_FARE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const LIVE_BOARD_BACKGROUND_DAILY_LIMIT = 125;
const LIVE_BOARD_MANUAL_DAILY_LIMIT = 15;
const LIVE_BOARD_MAX_AGE_SECONDS = {
    'peak': 10 * 60,
    'shoulder': 30 * 60,
    'non-active': 60 * 60,
} satisfies Record<LiveBoardActivityWindow, number>;
const dailyTimetableRefreshes = new Map<
    string,
    Promise<Snapshot<TDXFullTimetable[]>>
>();
const routeFareRefreshes = new Map<string, Promise<TDXODFare[]>>();
let liveBoardRefresh: Promise<DelaySnapshot> | null = null;
let liveBoardAdmission: Promise<DelaySnapshot | null> | null = null;

type LiveBoardActivityWindow = 'peak' | 'shoulder' | 'non-active';
type LiveBoardBudgetBucket = 'background' | 'manual';

export interface CachedRouteTimetable {
    timetables: TDXFullTimetable[];
    cacheStatus: ScheduleCacheStatus;
    snapshotFetchedAt: string | null;
    dailySnapshot?: Snapshot<TDXFullTimetable[]>;
}

export interface LiveBoardPolicy {
    activityWindow: LiveBoardActivityWindow;
    maxAgeSeconds: number;
    taipeiHour: number;
}

function pruneCutoff(date: Date, retentionDays: number) {
    return getTaipeiDate(new Date(date.getTime() - retentionDays * 86400000));
}

export function getLiveBoardPolicy(date = new Date()): LiveBoardPolicy {
    const taipeiHour = getTaipeiHour(date);
    let activityWindow: LiveBoardActivityWindow;

    if (isTaipeiWeekend(date)) {
        activityWindow =
            taipeiHour >= 9 && taipeiHour < 20 ? 'shoulder' : 'non-active';
    } else if (
        (taipeiHour >= 6 && taipeiHour < 9) ||
        (taipeiHour >= 16 && taipeiHour < 20)
    ) {
        activityWindow = 'peak';
    } else if (
        (taipeiHour >= 9 && taipeiHour < 16) ||
        (taipeiHour >= 20 && taipeiHour < 23)
    ) {
        activityWindow = 'shoulder';
    } else {
        activityWindow = 'non-active';
    }

    return {
        activityWindow,
        maxAgeSeconds: LIVE_BOARD_MAX_AGE_SECONDS[activityWindow],
        taipeiHour,
    };
}

export function timetableKey(date: string) {
    return `daily-timetable:${date}`;
}

export function routeTimetableKey(date: string, origin: string, dest: string) {
    return `daily-timetable-od:${date}:${origin}:${dest}`;
}

export function routeFareKey(origin: string, dest: string) {
    return `route-fare:${origin}:${dest}`;
}

function hasStationIdentity(id: unknown, name: unknown) {
    return (
        isValidStationId(id) &&
        typeof name === 'string' &&
        name.trim().length > 0
    );
}

function normalizeStation({ id, name, nameEn, lat, lon }: Station): Station {
    return {
        id,
        name,
        nameEn: typeof nameEn === 'string' && nameEn.trim() ? nameEn : name,
        lat: Number.isFinite(lat) ? lat : undefined,
        lon: Number.isFinite(lon) ? lon : undefined,
    };
}

function toStations(data: TDXStation[]): Station[] {
    return data.map((station) =>
        normalizeStation({
            id: station.StationID,
            name: station.StationName.Zh_tw,
            nameEn: station.StationName.En,
            lat: station.StationPosition?.PositionLat,
            lon: station.StationPosition?.PositionLon,
        })
    );
}

export async function refreshStations(
    env: Env,
    authentication?: Promise<string | null>
) {
    const data = await fetchTDX<TDXStation[] | { Stations?: TDXStation[] }>(
        env,
        'v3/Rail/TRA/Station',
        {
            searchParams: {
                $select: 'StationID,StationName,StationPosition',
                $top: '999',
            },
            tier: 'basic',
            caller: 'station-refresh',
            authentication,
        }
    );

    const catalog = Array.isArray(data) ? data : data?.Stations;
    if (
        !Array.isArray(catalog) ||
        catalog.length === 0 ||
        !catalog.every((station) =>
            hasStationIdentity(station?.StationID, station?.StationName?.Zh_tw)
        )
    ) {
        throw new TDXServiceError(
            'invalid-response',
            null,
            'TDX returned an invalid station catalog'
        );
    }

    const stations = toStations(catalog);
    await upsertSnapshot(env, STATIONS_KEY, stations, null);
    return stations;
}

export async function refreshTimetable(env: Env, date = getTaipeiDate()) {
    return (await refreshTimetableSnapshot(env, date)).data;
}

async function refreshTimetableSnapshot(
    env: Env,
    date: string,
    authentication?: Promise<string | null>
) {
    const today = date === getTaipeiDate();
    const path = today
        ? 'v3/Rail/TRA/DailyTrainTimetable/Today'
        : `v3/Rail/TRA/DailyTrainTimetable/TrainDate/${date}`;
    const data = await fetchTDX<TDXTimetableResponse>(env, path, {
        searchParams: {
            $select: 'TrainInfo,StopTimes',
        },
        tier: 'basic',
        caller: 'daily-timetable-refresh',
        authentication,
    });
    if (today && date !== getTaipeiDate())
        throw new TDXServiceError(
            'invalid-response',
            null,
            'Timetable request crossed Taipei midnight.'
        );
    // One corrupt service must not poison every route derived from this day.
    const timetables = Array.isArray(data.TrainTimetables)
        ? data.TrainTimetables.filter((row) => {
              if (!row) return false;
              const { TrainInfo, StopTimes } = row;
              return (
                  typeof TrainInfo?.TrainNo === 'string' &&
                  TrainInfo.TrainNo.length &&
                  typeof TrainInfo.TrainTypeName?.Zh_tw === 'string' &&
                  Array.isArray(StopTimes) &&
                  StopTimes.length >= 2 &&
                  StopTimes.every(
                      (stop) =>
                          typeof stop?.StationID === 'string' &&
                          typeof stop.StationName?.Zh_tw === 'string'
                  )
              );
          })
        : [];
    if (timetables.length === 0) {
        throw new TDXServiceError(
            'invalid-response',
            null,
            `TDX returned no national timetable for ${date}`
        );
    }

    const key = timetableKey(date);
    const fetchedAt = new Date().toISOString();
    // Timetables do not use HTTP validators. Store a unique source ID in
    // last_modified so equal or out-of-order clocks cannot alias two writes.
    const version = crypto.randomUUID();
    await upsertSnapshot(env, key, timetables, version, fetchedAt);
    return {
        key,
        data: timetables,
        last_modified: version,
        fetched_at: fetchedAt,
    };
}

async function refreshRouteFares(
    env: Env,
    origin: string,
    dest: string
): Promise<TDXODFare[]> {
    const data = await fetchTDX<TDXODFareResponse | TDXODFare[]>(
        env,
        `v3/Rail/TRA/ODFare/${origin}/to/${dest}`,
        {
            tier: 'basic',
            caller: 'route-fare-refresh',
        }
    );
    const rows = Array.isArray(data) ? data : data.ODFares;
    if (!Array.isArray(rows))
        throw new TDXServiceError(
            'invalid-response',
            null,
            'Invalid route fare response'
        );
    const fares = rows.filter((row) => Array.isArray(row?.Fares));
    if (rows.length && !fares.length)
        throw new TDXServiceError(
            'invalid-response',
            null,
            'No usable route fare records'
        );

    await upsertSnapshot(env, routeFareKey(origin, dest), fares, null);
    return fares;
}

export async function getRouteFares(
    env: Env,
    origin: string,
    dest: string
): Promise<TDXODFare[]> {
    const key = routeFareKey(origin, dest);
    const snapshot = await getSnapshot<TDXODFare[]>(env, key);
    if (
        snapshot &&
        getSnapshotAgeSeconds(snapshot) <= ROUTE_FARE_MAX_AGE_SECONDS
    ) {
        return snapshot.data;
    }

    const existingRefresh = routeFareRefreshes.get(key);
    if (existingRefresh) {
        return existingRefresh;
    }

    const refresh = refreshRouteFares(env, origin, dest)
        .catch((error) => {
            if (snapshot) {
                console.error('Failed to refresh route fares:', error);
                return snapshot.data;
            }

            throw error;
        })
        .finally(() => routeFareRefreshes.delete(key));
    routeFareRefreshes.set(key, refresh);
    return refresh;
}

export function filterRouteTimetables(
    timetables: TDXFullTimetable[],
    origin: string,
    dest: string
) {
    const routeTimetables: TDXFullTimetable[] = [];

    for (const timetable of timetables) {
        const stops = timetable.StopTimes || [];
        let originStop: TDXFullTimetable['StopTimes'][number] | null = null;
        let destStop: TDXFullTimetable['StopTimes'][number] | null = null;

        for (const stop of stops) {
            if (!originStop) {
                if (stop.StationID === origin) {
                    originStop = stop;
                }
                continue;
            }

            if (stop.StationID === dest) {
                destStop = stop;
                break;
            }
        }

        if (originStop && destStop) {
            routeTimetables.push({
                ...timetable,
                StopTimes: [originStop, destStop],
                SuspendedStationNames:
                    timetable.SuspendedStationNames ??
                    stops
                        .filter((stop) => stop.SuspendedFlag === 1)
                        .map((stop) => stop.StationName.Zh_tw),
            });
        }
    }

    return routeTimetables;
}

async function refreshLiveBoardUncached(env: Env) {
    const previous = await getSnapshot<DelaySnapshot>(env, LIVE_BOARD_KEY);
    const response = await fetchTDXWithCache<{
        TrainLiveBoards?: { TrainNo: string; DelayTime?: number }[];
        TrainLiveBoardList?: { TrainNo: string; DelayTime?: number }[];
    }>(env, 'v3/Rail/TRA/TrainLiveBoard', {
        tier: 'basic',
        searchParams: {
            $select: 'TrainNo,DelayTime',
        },
        ifModifiedSince: previous?.last_modified,
        caller: 'live-board-refresh',
    });

    if (response.notModified && previous?.last_modified) {
        await revalidateSnapshot(env, previous);
        const current = await getLiveBoardSnapshot(env);
        if (!current)
            throw new Error('Live board disappeared during revalidation');
        return current.data;
    }

    const liveData =
        response.data?.TrainLiveBoards ?? response.data?.TrainLiveBoardList;
    if (!Array.isArray(liveData))
        throw new TDXServiceError(
            'invalid-response',
            null,
            'Invalid live board response'
        );
    const delays: Record<string, number> = {};
    for (const train of liveData) {
        const delay = train?.DelayTime;
        if (
            typeof train?.TrainNo === 'string' &&
            delay != null &&
            Number.isInteger(delay) &&
            delay >= 0
        ) {
            delays[train.TrainNo] = delay;
        }
    }
    const snapshot: DelaySnapshot = { delays };

    await upsertSnapshot(env, LIVE_BOARD_KEY, snapshot, response.lastModified);

    return snapshot;
}

export async function refreshLiveBoard(env: Env) {
    if (liveBoardRefresh) {
        return liveBoardRefresh;
    }

    liveBoardRefresh = refreshLiveBoardUncached(env).finally(() => {
        liveBoardRefresh = null;
    });
    return liveBoardRefresh;
}

function logLiveBoardRefreshSkipped(
    reason: string,
    mode: LiveBoardBudgetBucket | 'cron-demand' | 'auto-demand',
    policy: LiveBoardPolicy
) {
    console.info(
        JSON.stringify({
            event: 'live_board_refresh_skipped',
            reason,
            mode,
            activityWindow: policy.activityWindow,
            taipeiHour: policy.taipeiHour,
            maxAgeSeconds: policy.maxAgeSeconds,
        })
    );
}

async function refreshLiveBoardWithBudget(
    env: Env,
    bucket: LiveBoardBudgetBucket,
    date = new Date(),
    clientBucket?: string
) {
    if (liveBoardRefresh) {
        return liveBoardRefresh;
    }

    if (liveBoardAdmission) {
        return liveBoardAdmission;
    }

    liveBoardAdmission = (async () => {
        if (liveBoardRefresh) {
            return liveBoardRefresh;
        }

        const limit =
            bucket === 'manual'
                ? LIVE_BOARD_MANUAL_DAILY_LIMIT
                : LIVE_BOARD_BACKGROUND_DAILY_LIMIT;
        if (bucket === 'manual' && clientBucket) {
            const clientReserved = await reserveLiveRefreshCall(
                env,
                clientBucket,
                MANUAL_LIVE_REFRESH_CLIENT_DAILY_LIMIT,
                date
            );

            if (!clientReserved) {
                logLiveBoardRefreshSkipped(
                    'client-daily-budget-exhausted',
                    bucket,
                    getLiveBoardPolicy(date)
                );
                return null;
            }
        }

        const reserved = await reserveLiveRefreshCall(env, bucket, limit, date);

        if (!reserved) {
            logLiveBoardRefreshSkipped(
                'daily-budget-exhausted',
                bucket,
                getLiveBoardPolicy(date)
            );
            return null;
        }

        return refreshLiveBoard(env);
    })().finally(() => {
        liveBoardAdmission = null;
    });

    return liveBoardAdmission;
}

export async function refreshLiveBoardForManual(
    env: Env,
    date = new Date(),
    clientBucket?: string
) {
    return refreshLiveBoardWithBudget(env, 'manual', date, clientBucket);
}

export async function refreshLiveBoardForAuto(
    env: Env,
    origin: string,
    dest: string,
    date = new Date()
) {
    const policy = getLiveBoardPolicy(date);
    const sinceIso = getLookbackIso(LIVE_BOARD_DEMAND_LOOKBACK_DAYS, date);
    const hasAnyDemand = await hasAnyRecentRouteTimeInterest(env, sinceIso);
    const hasRelatedDemand =
        !hasAnyDemand ||
        (await hasRecentRelatedRouteTimeInterest(
            env,
            origin,
            dest,
            policy.taipeiHour,
            sinceIso
        ));

    if (!hasRelatedDemand) {
        logLiveBoardRefreshSkipped(
            'no-related-route-hour-demand',
            'auto-demand',
            policy
        );
        return null;
    }

    return refreshLiveBoardWithBudget(env, 'background', date);
}

export async function refreshLiveBoardForCron(env: Env, date = new Date()) {
    const policy = getLiveBoardPolicy(date);
    const snapshot = await getLiveBoardSnapshot(env);
    if (snapshot && getSnapshotAgeSeconds(snapshot) <= policy.maxAgeSeconds) {
        logLiveBoardRefreshSkipped('fresh-enough', 'cron-demand', policy);
        return null;
    }

    const sinceIso = getLookbackIso(LIVE_BOARD_DEMAND_LOOKBACK_DAYS, date);
    const hasAnyDemand = await hasAnyRecentRouteTimeInterest(env, sinceIso);
    const hasTimeDemand =
        !hasAnyDemand ||
        (await hasRecentRouteTimeInterest(env, policy.taipeiHour, sinceIso));

    if (!hasTimeDemand) {
        logLiveBoardRefreshSkipped('no-hour-demand', 'cron-demand', policy);
        return null;
    }

    // Delayed cron delivery must spend the budget for the actual call day.
    return refreshLiveBoardWithBudget(env, 'background');
}

export async function ensureStations(env: Env) {
    const snapshot = await getSnapshot<Station[]>(env, STATIONS_KEY);
    const stations = snapshot?.data;
    const usable = Array.isArray(stations)
        ? stations.filter((station) =>
              hasStationIdentity(station?.id, station?.name)
          )
        : [];
    return usable.length ? usable.map(normalizeStation) : refreshStations(env);
}

export async function getLiveBoardSnapshot(env: Env) {
    return getSnapshot<DelaySnapshot>(env, LIVE_BOARD_KEY);
}

export function getSnapshotAgeSeconds(snapshot: Snapshot<unknown>) {
    return Math.max(
        0,
        Math.floor((Date.now() - Date.parse(snapshot.fetched_at)) / 1000)
    );
}

export async function ensureTimetable(env: Env, date: string) {
    return (await ensureTimetableSnapshot(env, date)).data;
}

export async function ensureTimetableSnapshot(
    env: Env,
    date: string,
    previous?: Snapshot<TDXFullTimetable[]>
) {
    // Route derivation may already have loaded the national timetable.
    // Only a unique source version can establish that it is still current.
    const key = timetableKey(date);
    if (
        previous?.key === key &&
        previous.last_modified &&
        previous.data.length
    ) {
        const current = await getSnapshotVersion(env, key);
        if (
            current?.last_modified === previous.last_modified &&
            current.fetched_at === previous.fetched_at
        )
            return previous;
    }
    const snapshot = await getSnapshot<TDXFullTimetable[]>(env, key);
    if (snapshot && snapshot.data.length > 0) {
        return snapshot;
    }

    const existingRefresh = dailyTimetableRefreshes.get(date);
    if (existingRefresh) {
        return existingRefresh;
    }

    const refresh = refreshTimetableSnapshot(env, date).finally(() =>
        dailyTimetableRefreshes.delete(date)
    );
    dailyTimetableRefreshes.set(date, refresh);
    return refresh;
}

async function deriveRouteFromDailySnapshot(
    env: Env,
    date: string,
    origin: string,
    dest: string,
    snapshot: Snapshot<TDXFullTimetable[]>
): Promise<CachedRouteTimetable> {
    const timetables = filterRouteTimetables(snapshot.data, origin, dest);
    try {
        await upsertSnapshot(
            env,
            routeTimetableKey(date, origin, dest),
            timetables,
            snapshot.last_modified,
            snapshot.fetched_at
        );
    } catch (error) {
        console.error('Failed to cache derived route timetable:', error);
    }

    return {
        timetables,
        cacheStatus: 'derived',
        dailySnapshot: snapshot,
        snapshotFetchedAt: snapshot.fetched_at,
    };
}

export async function getCachedRouteTimetable(
    env: Env,
    date: string,
    origin: string,
    dest: string
): Promise<CachedRouteTimetable> {
    return resolveRouteTimetable(env, date, origin, dest);
}

function cachedRoute(
    snapshot: Snapshot<TDXFullTimetable[]>
): CachedRouteTimetable {
    return {
        timetables: snapshot.data,
        cacheStatus: 'hit',
        snapshotFetchedAt: snapshot.fetched_at,
    };
}

async function resolveRouteTimetable(
    env: Env,
    date: string,
    origin: string,
    dest: string,
    refreshedDaily?: Snapshot<TDXFullTimetable[]>
): Promise<CachedRouteTimetable> {
    const [routeSnapshot, source] = await Promise.all([
        getSnapshot<TDXFullTimetable[]>(
            env,
            routeTimetableKey(date, origin, dest)
        ),
        refreshedDaily ?? getSnapshotVersion(env, timetableKey(date)),
    ]);
    // Rebuild derived routes when the daily source changes or stop context is absent.
    const routeHasServiceContext = routeSnapshot?.data.every(
        (train) => train.SuspendedStationNames !== undefined
    );
    const matches = (
        daily: Pick<Snapshot<unknown>, 'last_modified' | 'fetched_at'>
    ) =>
        routeSnapshot &&
        routeHasServiceContext &&
        (daily.last_modified || routeSnapshot.last_modified
            ? routeSnapshot.last_modified === daily.last_modified
            : Date.parse(routeSnapshot.fetched_at) >=
              Date.parse(daily.fetched_at));
    if (
        routeSnapshot &&
        routeSnapshot.data.length > 0 &&
        (!source || matches(source))
    ) {
        return cachedRoute(routeSnapshot);
    }

    const dailySnapshot =
        refreshedDaily ??
        (await getSnapshot<TDXFullTimetable[]>(env, timetableKey(date)));
    if (dailySnapshot && dailySnapshot.data.length > 0) {
        if (routeSnapshot && matches(dailySnapshot)) {
            return { ...cachedRoute(routeSnapshot), dailySnapshot };
        }
        return deriveRouteFromDailySnapshot(
            env,
            date,
            origin,
            dest,
            dailySnapshot
        );
    }

    if (routeSnapshot && routeSnapshot.data.length > 0) {
        return cachedRoute(routeSnapshot);
    }

    return {
        timetables: [],
        cacheStatus: 'warming',
        snapshotFetchedAt: null,
    };
}

export async function ensureRouteTimetable(
    env: Env,
    date: string,
    origin: string,
    dest: string
) {
    const cached = await getCachedRouteTimetable(env, date, origin, dest);
    if (cached.cacheStatus !== 'warming') {
        return cached.timetables;
    }

    const daily = await ensureTimetableSnapshot(env, date);
    const routeTimetables = filterRouteTimetables(daily.data, origin, dest);
    await upsertSnapshot(
        env,
        routeTimetableKey(date, origin, dest),
        routeTimetables,
        daily.last_modified,
        daily.fetched_at
    );
    return routeTimetables;
}

export async function getLiveBoard(env: Env) {
    const snapshot = await getSnapshot<DelaySnapshot>(env, LIVE_BOARD_KEY);
    return snapshot?.data ?? refreshLiveBoard(env);
}

export async function refreshDailySnapshots(env: Env) {
    const now = new Date();
    const today = getTaipeiDate(now);
    const tomorrow = getNextTaipeiDate(now);

    // Keep pending I/O within this invocation. Only completed tokens are cached.
    const authentication = getAccessToken(env);
    await Promise.all([
        refreshStations(env, authentication),
        refreshTimetableSnapshot(env, today, authentication),
        refreshTimetableSnapshot(env, tomorrow, authentication),
        pruneSnapshots(
            env,
            pruneCutoff(now, ROUTE_TIMETABLE_RETENTION_DAYS),
            pruneCutoff(now, FULL_TIMETABLE_RETENTION_DAYS)
        ),
    ]);

    const routes = await getTopRouteInterests(env, POPULAR_ROUTE_PREWARM_LIMIT);
    if (!routes.length) return;
    // A concurrent refresh may have committed since our fetch. Read the
    // persisted winner once per date and share it across all popular routes.
    await Promise.all(
        [today, tomorrow].map(async (date) => {
            const daily = await getSnapshot<TDXFullTimetable[]>(
                env,
                timetableKey(date)
            );
            if (!daily?.data.length) return;
            await Promise.all(
                routes.map(({ origin, dest }) =>
                    resolveRouteTimetable(env, date, origin, dest, daily)
                )
            );
        })
    );
}
