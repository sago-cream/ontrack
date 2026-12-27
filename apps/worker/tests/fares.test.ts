import { expect, test } from 'bun:test';

import { journeyFares } from '../src/fares';
import type { TDXODFare } from '../src/types';

function row(
    TrainType: number,
    TravelDistance: number,
    TicketType: number,
    Price: number
): TDXODFare {
    return {
        TrainType,
        TravelDistance,
        Direction: 1,
        Fares: [{ TicketType, Price, FareClass: 1, CabinClass: 1 }],
    };
}
test('separate adult stored-value and paper fares for the entry and exit stations', () => {
    expect(
        journeyFares([
            row(3, 164.6, 1, 500),
            row(6, 164.6, 1, 322),
            row(3, 164.6, 3, 440),
            row(3, 190, 3, 511),
        ])
    ).toEqual({ km: 164.6, local: 322, express: 440 });
    expect(journeyFares([row(3, 164.6, 1, 500)]).express).toBeUndefined();
    expect(journeyFares([]).km).toBeUndefined();
});
