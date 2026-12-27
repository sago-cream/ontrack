import type { TDXODFare } from './types';

// TDX Rail ODFare: ticket 1 = ordinary single, 3 = stored-value card.
// Use the shortest published fare distance for a single tap-in/tap-out.
export function journeyFares(rows: TDXODFare[]) {
    const distances = rows
        .map((row) => row?.TravelDistance)
        .filter((d) => Number.isFinite(d) && d > 0);
    const km = distances.length ? Math.min(...distances) : undefined;
    function adult(types: number[], ticket: number) {
        const prices = rows
            .filter(
                (row) =>
                    types.includes(row?.TrainType) &&
                    (!km || row.TravelDistance === km)
            )
            .flatMap((row) => row.Fares)
            .filter(
                (f) =>
                    f?.TicketType === ticket &&
                    f.CabinClass === 1 &&
                    f.FareClass === 1 &&
                    Number.isFinite(f.Price) &&
                    f.Price > 0
            )
            .map((f) => f.Price);
        return prices.length ? Math.min(...prices) : undefined;
    }
    return {
        km,
        local: adult([6, 10], 3) ?? adult([6, 10], 1),
        express: adult([3], 3),
    };
}
