import { useEffect, useState } from 'react';

import { api } from '../api/client';
import { mainLine, mixedPrice } from '../fares';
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
    if (train.price !== undefined) return train;
    const schedule = await api.getSchedule(from, to, date);
    return {
        ...train,
        price: schedule.trains.find((t) => t.trainNo === train.trainNo)?.price,
        fareKm: schedule.journeyFares?.km,
    };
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
    const [fare, setFare] = useState<[TrainInfo, TrainInfo] | null>();
    const { first, second, viaId } = change;
    useEffect(() => {
        if (first.price !== undefined && second.price !== undefined) return;
        let stale = false;
        Promise.all([
            legFare(origin, viaId, date, first),
            legFare(viaId, destination, date, second),
        ])
            .then(([a, b]) => {
                if (!stale) setFare([a, b]);
            })
            .catch(() => {
                if (!stale) setFare(null);
            });
        return () => {
            stale = true;
        };
    }, [first, second, viaId, origin, destination, date]);
    const en = language === 'en';
    const legs =
        first.price !== undefined && second.price !== undefined
            ? [first, second]
            : fare;
    if (legs === undefined) return <>{en ? 'Loading…' : '查票價中'}</>;
    const mixed =
        legs &&
        mainLine(origin, viaId) &&
        mainLine(viaId, destination) &&
        legs[0].direction === legs[1].direction
            ? mixedPrice(legs[0], legs[1])
            : null;
    const value = mixed ?? totalFare(legs?.[0].price, legs?.[1].price);
    if (value === null) return <>{en ? 'No fare data' : '票價未提供'}</>;
    const kind =
        mixed != null ? (en ? 'Mixed' : '異級') : en ? 'Split' : '分票';
    return (
        <span>
            {kind} NT${value.toLocaleString('en-US')}
        </span>
    );
}
