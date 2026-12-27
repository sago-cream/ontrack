import { expect, test } from 'bun:test';

import { cardPrice, mainLine, mixedPrice } from './fares';
import { storyTrains } from './fixtures/storyFixtures';

const express = { ...storyTrains[0], fareKm: 7.2 };
const local = { ...storyTrains[2], fareKm: 5.4 };
test('TRA mixed ticket examples apply a single minimum to the entire journey', () => {
    expect(mixedPrice(express, local)).toBe(36);
    expect(mixedPrice(local, express)).toBe(36);
    expect(mixedPrice(express, { ...local, fareKm: 2.4 })).toBe(34);
    expect(mixedPrice(local, local)).toBeNull();
    expect(
        mixedPrice({ ...local, fareKm: 7.2 }, { ...express, fareKm: 157.4 })
    ).toBe(496);
});
test('one card journey applies the 50 km threshold once regardless of leg order', () => {
    for (const legs of [[express], [local, express], [express, local]]) {
        expect(cardPrice(legs, { km: 7.2 }, true)).toBe(22);
        expect(cardPrice(legs, { km: 50 }, true)).toBe(109);
        expect(cardPrice(legs, { km: 51 }, true)).toBe(112);
        expect(cardPrice(legs, { km: 164.6 }, true)).toBe(440);
        expect(cardPrice(legs, { km: 140.6 }, true)).toBe(372);
    }
    expect(
        cardPrice(
            [local, { ...express, trainType: '莒光' }],
            { km: 164.6 },
            true
        )
    ).toBe(322);
    expect(
        cardPrice(
            [local, { ...express, trainType: '自強(3000)' }],
            { express: 440 },
            true
        )
    ).toBeNull();
});
test('prefer published fares and avoid guessing unsupported or missing fares', () => {
    expect(cardPrice([express], { express: 123 }, false)).toBe(123);
    expect(cardPrice([local], { local: 29 }, false)).toBe(29);
    expect(cardPrice([express], { local: 322 }, true)).toBeNull();
    expect(
        cardPrice([local], { km: 11.2 }, mainLine('7335', '7332'))
    ).toBeNull();
});

test('zero published adult fares use applicable mileage or stay unavailable', () => {
    const fares = { km: 164.6, local: 0, express: 0 };
    expect(cardPrice([local], fares, true)).toBe(322);
    expect(cardPrice([express], fares, true)).toBe(440);
    expect(cardPrice([local, express], fares, true)).toBe(440);
    expect(cardPrice([local, express], fares, false)).toBeNull();
    expect(cardPrice([local], { local: 0 }, true)).toBeNull();
});
