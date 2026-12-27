import { useEffect, useState } from 'react';

import { api } from '../api/client';
import { useI18n } from '../i18n/useI18n';
import { totalFare } from '../transfers';
import type { TrainInfo } from '../types';

type Change = NonNullable<TrainInfo['transfer']>;

async function legFare(
    from: string,
    to: string,
    date: string,
    train: TrainInfo
) {
    if (train.price !== undefined) return train.price;
    const schedule = await api.getSchedule(from, to, date);
    return schedule.trains.find((t) => t.trainNo === train.trainNo)?.price;
}

// The network timetable contains stop times only. Request fares solely for
// displayed legs, reusing station-pair results when they already have prices.
export function TransferFare({
    change,
    origin,
    destination,
    date,
}: {
    change: Change;
    origin: string;
    destination: string;
    date: string;
}) {
    const { language } = useI18n();
    const [fare, setFare] = useState<number | null | undefined>();
    const { first, second, viaId } = change;
    useEffect(() => {
        if (first.price !== undefined && second.price !== undefined) return;
        let stale = false;
        Promise.all([
            legFare(origin, viaId, date, first),
            legFare(viaId, destination, date, second),
        ])
            .then(([a, b]) => {
                if (!stale) setFare(totalFare(a, b));
            })
            .catch(() => {
                if (!stale) setFare(null);
            });
        return () => {
            stale = true;
        };
    }, [first, second, viaId, origin, destination, date]);
    const value =
        first.price !== undefined && second.price !== undefined
            ? totalFare(first.price, second.price)
            : fare;
    const en = language === 'en';
    if (value === undefined) return <>{en ? 'Loading…' : '查票價中'}</>;
    if (value === null) return <>{en ? 'No fare data' : '票價未提供'}</>;
    return (
        <>
            <span title={en ? 'Total for both legs' : '兩段票價合計'}>
                NT${value.toLocaleString('en-US')}
            </span>
        </>
    );
}
