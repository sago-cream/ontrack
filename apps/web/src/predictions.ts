import type { Interchange } from './transfers';
import type { ScheduleResponse, TrainInfo } from './types';

function lifetime(ms: number) {
    const taipei = new Date(ms + 8 * 3600000);
    const hour = taipei.getUTCHours();
    if ([0, 6].includes(taipei.getUTCDay()))
        return hour >= 9 && hour < 20 ? 1800000 : 3600000;
    if ((hour >= 6 && hour < 9) || (hour >= 16 && hour < 20)) return 600000;
    return hour >= 9 && hour < 23 ? 1800000 : 3600000;
}

export function predictionDeadline(
    meta: ScheduleResponse['meta'],
    received: number
) {
    if (meta && meta.liveDataStatus !== 'fresh') return 0;
    const stamp = Date.parse(meta?.liveDataFetchedAt ?? '');
    const observed = Math.min(
        Number.isFinite(stamp) ? stamp : received,
        received - Math.max(0, meta?.liveDataAgeSeconds ?? 0) * 1000
    );
    // A stricter window can start before the original deadline. Never revive expired data.
    const nextHour = received - (received % 3600000) + 3600000;
    return Math.min(
        observed + lifetime(received),
        Math.max(nextHour, observed + lifetime(nextHour))
    );
}

function scheduled(train: TrainInfo): TrainInfo {
    return {
        ...train,
        delay: undefined,
        status: train.status === 'cancelled' ? 'cancelled' : 'unknown',
    };
}

export interface TimedInterchange extends Interchange {
    firstDeadline?: number;
    secondDeadline?: number;
}

export interface Board {
    trains: TrainInfo[];
    groups: TimedInterchange[];
    deadline?: number;
    fetchedAt: number;
    connectionsFailed?: boolean;
}

export function nextExpiry(board: Board) {
    let next = board.deadline ?? Infinity;
    for (const group of board.groups)
        next = Math.min(
            next,
            group.firstDeadline ?? Infinity,
            group.secondDeadline ?? Infinity
        );
    return Number.isFinite(next) ? next : undefined;
}

export function expireBoard(board: Board, now: number): Board {
    if (now < (nextExpiry(board) ?? Infinity)) return board;
    const expired = board.deadline != null && now >= board.deadline;
    return {
        ...board,
        deadline: expired ? undefined : board.deadline,
        trains: expired ? board.trains.map(scheduled) : board.trains,
        groups: board.groups.map((g) => {
            const first = g.firstDeadline != null && now >= g.firstDeadline;
            const second = g.secondDeadline != null && now >= g.secondDeadline;
            return {
                ...g,
                firstDeadline: first ? undefined : g.firstDeadline,
                secondDeadline: second ? undefined : g.secondDeadline,
                first: first ? g.first.map(scheduled) : g.first,
                second: second ? g.second.map(scheduled) : g.second,
            };
        }),
    };
}

export function scheduleNotice(board: Board, empty: boolean) {
    if (board.connectionsFailed) return 'train.transfersIncomplete';
    return empty ? 'train.noTrainsAvailable' : null;
}
