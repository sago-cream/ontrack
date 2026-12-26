import type { TimeMode } from './components/TimeSelector';
import { canBoardTrain, supportsElectronicTicket } from './trainEligibility';
import type { Station, TrainInfo } from './types';

export function suggestVia(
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
    return (
        stations
            .filter((s) => hubs.test(s.name.replace('台', '臺')))
            .sort((a, b) => cost(a) - cost(b))[0] ?? stations[0]
    );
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
