import { supportsElectronicTicket } from './trainEligibility';
import type { JourneyFares, TrainInfo } from './types';

// TRA fare rules effective 2025-06-23, sections on 異級票 and 電子票證.
// https://www.railway.gov.tw/tra-tip-web/tip/file/93ca9390-f225-49f5-89f7-ba82c4bc3157
// Integer hundredths of a dollar per km, distances in tenths of a km.
const rates = {
    local: [218, 192, 181, 153, 142],
    chu: [261, 230, 217, 183, 170],
    express: [339, 298, 281, 237, 220],
    card: [218, 298, 281, 237, 220],
};
function fareClass(type: string) {
    if (/自強|普悠瑪|太魯閣/.test(type)) return 'express';
    if (type.includes('莒光')) return 'chu';
    if (type.includes('區間')) return 'local';
}
function amount(km: number, kind: keyof typeof rates) {
    let remaining = Math.round(km * 10);
    let sum = 0;
    for (const [i, width] of [500, 500, 1000, 1000, Infinity].entries()) {
        const part = Math.min(remaining, width);
        sum += part * rates[kind][i];
        remaining -= part;
        if (!remaining) break;
    }
    return Math.round(sum / 1000);
}

export function mainLine(origin: string, dest: string) {
    return ![origin, dest].some((id) =>
        /^(119[1-4]|120[1-8]|343[1-6]|427[12]|733[1-6]|736[12])$/.test(id)
    );
}

export function cardPrice(
    trains: TrainInfo[],
    fares: JourneyFares,
    main: boolean
) {
    if (
        !trains.length ||
        trains.some(
            (t) => !supportsElectronicTicket(t) || !fareClass(t.trainType)
        )
    )
        return null;
    const express = trains.some((t) => fareClass(t.trainType) === 'express');
    if (express && fares.express != null && fares.express > 0)
        return fares.express;
    if (
        !express ||
        (fares.km && fares.km <= 50) ||
        (fares.local != null && fares.local <= 109 && main)
    ) {
        if (fares.local != null && fares.local > 0) return fares.local;
    }
    if (!main || !fares.km || !Number.isFinite(fares.km) || fares.km <= 0)
        return null;
    return amount(Math.max(10, fares.km), express ? 'card' : 'local');
}

// An issued mixed-class through ticket applies the minimum once. Do not
// infer a through ticket for two separately reserved trains or a branch.
export function mixedPrice(first: TrainInfo, second: TrainInfo) {
    const a = fareClass(first.trainType),
        b = fareClass(second.trainType);
    const x = first.fareKm,
        y = second.fareKm;
    if (
        !a ||
        !b ||
        a === b ||
        !x ||
        !y ||
        x <= 0 ||
        y <= 0 ||
        ![a, b].includes('local') ||
        /商務|騰雲/.test(first.trainType + second.trainType)
    )
        return null;
    if (x + y < 10) return amount(10, a === 'local' ? b : a);
    return amount(x, a) + amount(y, b);
}
