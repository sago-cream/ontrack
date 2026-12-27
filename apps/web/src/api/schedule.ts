import { canBoardTrain, isJourneyCancelled } from '../trainEligibility';
import type { ConnectionTrain, ScheduleResponse, TrainInfo } from '../types';

function text(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}
function nonnegative(value?: number | null) {
    return value != null && Number.isFinite(value) && value >= 0
        ? value
        : undefined;
}
function isService(row: TrainInfo | ConnectionTrain) {
    return text(row?.trainNo) && text(row.trainType);
}
function cleanDelay(value?: number) {
    return Number.isInteger(value) ? nonnegative(value) : undefined;
}

// A malformed optional row shouldn't take down a whole station pair. Keep
// withdrawn services visible even when the railway removed their times.
function directServices(rows: TrainInfo[]) {
    const trains = new Map<string, TrainInfo>();
    for (const row of rows) {
        if (!isService(row)) continue;
        const cancelled = isJourneyCancelled(row);
        if (!cancelled && (!canBoardTrain(row) || trains.has(row.trainNo)))
            continue;
        const train = {
            ...row,
            departureTime: text(row.departureTime)
                ? row.departureTime
                : '--:--',
            arrivalTime: text(row.arrivalTime) ? row.arrivalTime : '--:--',
            status: row.status ?? 'unknown',
            delay: cleanDelay(row.delay),
            price: nonnegative(row.price) ?? null,
        };
        // Transfer objects are built locally after filtering both services.
        delete train.transfer;
        trains.set(row.trainNo, train);
    }
    return [...trains.values()];
}

function connectionServices(
    rows: ConnectionTrain[],
    origin: string,
    dest: string
) {
    if (!Array.isArray(rows)) return [];
    const services: ConnectionTrain[] = [];
    for (const row of rows) {
        if (
            !isService(row) ||
            isJourneyCancelled(row) ||
            !text(row.anchor) ||
            !Array.isArray(row.calls)
        )
            continue;
        const calls: ConnectionTrain['calls'] = [];
        for (const call of row.calls) {
            if (!Array.isArray(call)) continue;
            const [id, time, price, km] = call;
            if (!text(id) || !text(time) || id === origin || id === dest)
                continue;
            calls.push([id, time, nonnegative(price), nonnegative(km)]);
        }
        if (calls.length)
            services.push({
                ...row,
                calls,
                delay: cleanDelay(row.delay),
                stopIds:
                    Array.isArray(row.stopIds) && row.stopIds.every(text)
                        ? row.stopIds
                        : undefined,
            });
    }
    return services;
}

export function normalizeSchedule(
    data: ScheduleResponse,
    origin: string,
    dest: string,
    date?: string
): ScheduleResponse {
    if (
        !Array.isArray(data?.trains) ||
        data.origin?.id !== origin ||
        data.destination?.id !== dest ||
        !text(data.date) ||
        (date && data.date !== date)
    )
        throw new Error('Invalid schedule response');
    const { connections, journeyFares } = data;
    return {
        ...data,
        trains: directServices(data.trains),
        connections: connections && {
            failed:
                connections.failed === true ||
                !Array.isArray(connections.first) ||
                !Array.isArray(connections.second),
            first: connectionServices(connections.first, origin, dest),
            second: connectionServices(connections.second, origin, dest),
        },
        journeyFares: journeyFares && {
            km: nonnegative(journeyFares.km),
            express: nonnegative(journeyFares.express) || undefined,
            local: nonnegative(journeyFares.local) || undefined,
        },
    };
}
