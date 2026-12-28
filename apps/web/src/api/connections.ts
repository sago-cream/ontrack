import { storyTransferLeg } from '../fixtures/storyFixtures';
import { predictionDeadline, type TimedInterchange } from '../predictions';
import { fallbackHubs, groupCalls } from '../transfers';
import type { ScheduleResponse, Station } from '../types';
import { api, isShowcaseMode } from './client';

export interface Connections {
    groups: TimedInterchange[];
    limited?: boolean;
    warming?: boolean;
    failed?: boolean;
}
export async function loadConnections(
    schedule: ScheduleResponse,
    stations: Station[]
): Promise<Connections> {
    if (schedule.connections)
        return {
            groups: groupCalls(schedule),
            failed: schedule.connections.failed,
        };
    const { origin, destination, date } = schedule;
    const choices = stations.filter(
        (s) => s.id !== origin.id && s.id !== destination.id
    );
    if (isShowcaseMode())
        return {
            groups: choices.length
                ? [
                      {
                          id: choices[0].id,
                          first: storyTransferLeg(schedule, 'first').trains,
                          second: storyTransferLeg(schedule, 'second').trains,
                      },
                  ]
                : [],
        };
    // Older Workers only support station pairs. Keep direct results available
    // even when one of the candidate stations is unavailable.
    const started = Date.now();
    const pairs = await Promise.allSettled(
        fallbackHubs(origin, destination, choices).map(async ({ id }) => {
            const [a, b] = await Promise.all([
                api.getSchedule(origin.id, id, date),
                api.getSchedule(id, destination.id, date),
            ]);
            return {
                id,
                firstDeadline: predictionDeadline(a.meta, started),
                secondDeadline: predictionDeadline(b.meta, started),
                first: a.trains,
                second: b.trains,
                warming: [a, b].some(
                    (s) => s.meta?.scheduleCacheStatus === 'warming'
                ),
            };
        })
    );
    const groups = pairs.flatMap((p) =>
        p.status === 'fulfilled' ? [p.value] : []
    );
    return {
        groups,
        limited: true,
        failed: groups.length !== pairs.length,
        warming: groups.some((g) => g.warming),
    };
}
