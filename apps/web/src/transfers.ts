import type { TimeMode } from './components/TimeSelector';
import {
    canBoardTrain,
    isJourneyCancelled,
    supportsElectronicTicket,
} from './trainEligibility';
import type { ScheduleResponse, Station, TrainInfo } from './types';

export const minimumWaitOptions = [5, 10, 15, 20, 30, 45, 60];

export function fallbackHubs(
    origin: Station,
    dest: Station,
    stations: Station[]
) {
    const hubs =
        /^(臺北|板橋|桃園|中壢|新竹|竹南|苗栗|豐原|臺中|彰化|二水|斗六|嘉義|臺南|新左營|高雄|屏東|枋寮|臺東|花蓮|蘇澳新|宜蘭|瑞芳|八堵|七堵|南港)$/;
    function distance(a: Station, b: Station) {
        if (a.lat == null || a.lon == null || b.lat == null || b.lon == null)
            return Infinity;
        return Math.hypot(a.lat - b.lat, (a.lon - b.lon) * 0.91);
    }
    function cost(s: Station) {
        const a = distance(origin, s),
            b = distance(s, dest);
        return a + b + 0.25 * Math.abs(a - b);
    }
    const seen = new Set([origin.id, dest.id]);
    return stations
        .filter((s) => {
            if (seen.has(s.id) || !hubs.test(s.name.replace('台', '臺')))
                return false;
            seen.add(s.id);
            return true;
        })
        .sort((a, b) => cost(a) - cost(b))
        .slice(0, 3);
}

export function minutes(time: string) {
    const [h, m] = time.split(':').map(Number);
    return h * 60 + m;
}
export function clock(n: number) {
    return [Math.floor(n / 60), n % 60]
        .map((v) => String(v).padStart(2, '0'))
        .join(':');
}
export interface Trip {
    via?: string;
    first: TrainInfo;
    second?: TrainInfo;
    start: number;
    end: number;
    reach: number;
    wait: number;
}
export function planTrips(
    direct: TrainInfo[],
    first: TrainInfo[],
    second: TrainInfo[],
    time: string,
    mode: TimeMode,
    ticketOnly: boolean,
    minimum: number
) {
    const target = minutes(time);
    function legs(trains: TrainInfo[]) {
        return trains
            .filter(
                (t) =>
                    canBoardTrain(t) &&
                    (!ticketOnly || supportsElectronicTicket(t))
            )
            .map((train) => ({
                train,
                start: minutes(train.departureTime) + (train.delay ?? 0),
                end: minutes(train.arrivalTime) + (train.delay ?? 0),
            }))
            .filter((l) => l.start < l.end && l.end < 1440);
    }
    const trips: Trip[] = legs(direct).map((l) => ({
        first: l.train,
        start: l.start,
        end: l.end,
        reach: l.end,
        wait: 0,
    }));
    const onward = legs(second).sort((a, b) => a.start - b.start);
    for (const a of legs(first)) {
        for (const b of onward) {
            const wait = b.start - a.end;
            if (wait > 120) break;
            if (wait < minimum || a.train.trainNo === b.train.trainNo) continue;
            trips.push({
                first: a.train,
                second: b.train,
                start: a.start,
                end: b.end,
                reach: a.end,
                wait,
            });
        }
    }
    return trips
        .filter((t) =>
            mode === 'arrival'
                ? t.end <= target
                : mode === 'lastTrain' || t.start >= target
        )
        .sort((a, b) =>
            mode === 'arrival' || mode === 'lastTrain'
                ? b.start - a.start || a.end - b.end
                : a.end - b.end || b.start - a.start
        );
}

export function intermediateStops(
    leg: TrainInfo,
    viaId: string,
    returningFromDestination: boolean
) {
    const ids = leg.stopIds;
    if (!ids) return;
    const index = ids.indexOf(viaId);
    if (index < 0) return;
    const stops = ids.slice(0, index);
    return returningFromDestination ? stops.reverse() : stops;
}

export interface Interchange {
    id: string;
    first: TrainInfo[];
    second: TrainInfo[];
}
export function groupCalls(schedule: ScheduleResponse) {
    const groups = new Map<string, Interchange>();
    for (const side of ['first', 'second'] as const) {
        for (const { anchor, calls, ...train } of schedule.connections?.[
            side
        ] ?? []) {
            if (isJourneyCancelled(train)) continue;
            for (const [id, time, price, fareKm] of calls) {
                const group: Interchange = groups.get(id) ?? {
                    id,
                    first: [],
                    second: [],
                };
                groups.set(id, group);
                const first = side === 'first';
                group[side].push({
                    ...train,
                    price,
                    fareKm,
                    status:
                        train.delay == null
                            ? 'unknown'
                            : train.delay > 0
                              ? 'delayed'
                              : 'on-time',
                    originStation: first ? schedule.origin.name : id,
                    destinationStation: first ? id : schedule.destination.name,
                    departureTime: first ? anchor : time,
                    arrivalTime: first ? time : anchor,
                });
            }
        }
    }
    return [...groups.values()];
}

export function compareTrips(
    direct: TrainInfo[],
    groups: Interchange[],
    time: string,
    mode: TimeMode,
    ticketOnly: boolean,
    minimum: number
) {
    const latest = mode === 'arrival' || mode === 'lastTrain';
    const directs = planTrips(direct, [], [], time, mode, ticketOnly, minimum);
    const baseline = directs[0];
    const gains = (trip: Trip) =>
        !baseline
            ? 0
            : latest
              ? trip.start - baseline.start
              : baseline.end - trip.end;
    const candidates: Trip[] = [];
    for (const group of groups) {
        const options = planTrips(
            [],
            group.first,
            group.second,
            time,
            mode,
            ticketOnly,
            minimum
        );
        for (const trip of options) {
            if (baseline && gains(trip) <= 0) break;
            candidates.push({ ...trip, via: group.id });
        }
    }
    // Keep identical journeys stable across timetable order and native clients.
    function byId(a = '', b = '') {
        return a < b ? -1 : a > b ? 1 : 0;
    }
    candidates.sort(
        (a, b) =>
            (latest
                ? b.start - a.start || a.end - b.end
                : a.end - b.end || b.start - a.start) ||
            b.wait - a.wait ||
            byId(a.first.trainNo, b.first.trainNo) ||
            byId(a.second?.trainNo, b.second?.trainNo) ||
            byId(a.via, b.via)
    );
    const unique = new Map<string, Trip>();
    for (const trip of candidates) {
        const key = trip.first.trainNo + '-' + trip.second?.trainNo;
        if (!unique.has(key)) unique.set(key, trip);
        if (unique.size === 3) break;
    }
    return {
        directs,
        baseline,
        alternatives: [...unique.values()],
        latest,
        gains,
    };
}

export function totalFare(first?: number | null, second?: number | null) {
    return first == null || second == null ? null : first + second;
}

export function rankedTrains(
    direct: TrainInfo[],
    groups: Interchange[],
    time: string,
    mode: TimeMode,
    ticketOnly: boolean,
    minimum: number,
    stationName: (id: string) => string
): TrainInfo[] {
    const { directs, alternatives } = compareTrips(
        direct,
        groups,
        time,
        mode,
        ticketOnly,
        minimum
    );
    const rows: TrainInfo[] = alternatives.map((trip) => {
        const { first, second, via, start, end, wait, reach } = trip;
        if (!second || !via) throw new Error('Missing transfer leg');
        return {
            trainNo: [first.trainNo, via, second.trainNo].join(':'),
            trainType: first.trainType,
            direction: first.direction,
            originStation: first.originStation,
            destinationStation: second.destinationStation,
            departureTime: clock(start),
            arrivalTime: clock(end),
            status: 'unknown',
            price: totalFare(first.price, second.price),
            transfer: {
                first,
                second,
                via: stationName(via),
                wait,
                reach: clock(reach),
                leave: clock(reach + wait),
                viaId: via,
            },
        };
    });
    if (rows.length === 3 && directs.length) rows.pop();
    return [...rows, ...directs.map((trip) => trip.first)].slice(0, 3);
}
