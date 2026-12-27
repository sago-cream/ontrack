import type { TDXFullTimetable } from './types';

// Send each relevant train once, with just the arrival or departure at
// possible interchanges. The client can change its time window without I/O.
export function connectionTrains(
    day: TDXFullTimetable[],
    origin: string,
    dest: string,
    delays: Map<string, number>
) {
    function side(first: boolean) {
        return day.flatMap(({ TrainInfo: info, StopTimes: stops }) => {
            if (info.SuspendedFlag === 1 || !stops?.length) return [];
            const index = stops.findIndex(
                (s) => s.StationID === (first ? origin : dest)
            );
            if (index < 0 || stops[index].SuspendedFlag === 1) return [];
            const anchor = first
                ? stops[index].DepartureTime
                : stops[index].ArrivalTime;
            if (!anchor) return [];
            const calls: [string, string][] = [];
            for (
                let i = index + (first ? 1 : -1);
                i >= 0 && i < stops.length;
                i += first ? 1 : -1
            ) {
                const stop = stops[i];
                if (stop.StationID === origin || stop.StationID === dest) break;
                const time = first ? stop.ArrivalTime : stop.DepartureTime;
                if (time && stop.SuspendedFlag !== 1)
                    calls.push([stop.StationID, time]);
            }
            return calls.length
                ? [
                      {
                          trainNo: info.TrainNo,
                          trainType: info.TrainTypeName.Zh_tw,
                          direction: info.Direction,
                          delay: delays.get(info.TrainNo),
                          terminusId:
                              info.EndingStationID || stops.at(-1)?.StationID,
                          // Preserve non-interchange stops before intersecting calls.
                          // Both arrays start at the search endpoint.
                          stopIds: calls.map(([id]) => id),
                          anchor,
                          calls,
                      },
                  ]
                : [];
        });
    }
    const first = side(true),
        second = side(false);
    function intersect(trains: typeof first, other: typeof first) {
        const ids = new Set(other.flatMap((t) => t.calls.map(([id]) => id)));
        return trains
            .map((t) => ({
                ...t,
                calls: t.calls.filter(([id]) => ids.has(id)),
            }))
            .filter((t) => t.calls.length);
    }
    return {
        first: intersect(first, second),
        second: intersect(second, first),
    };
}
