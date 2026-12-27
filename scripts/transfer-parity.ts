// Run with bun scripts/transfer-parity.ts on macOS. No server, simulator or TDX access required.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { normalizeSchedule } from '../apps/web/src/api/schedule';
import { buildDisplayState } from '../apps/web/src/components/TrainList';
import { cardPrice, mainLine, mixedPrice } from '../apps/web/src/fares';
import {
    transferMock,
    transferScenarios,
    transferStations,
} from '../apps/web/src/fixtures/storyFixtures';
import { supportsElectronicTicket } from '../apps/web/src/trainEligibility';
import {
    clock,
    groupCalls,
    rankedTrains,
    totalFare,
} from '../apps/web/src/transfers';
import type { ScheduleResponse, TrainInfo } from '../apps/web/src/types';

type Fixture = ScheduleResponse & {
    connections: NonNullable<ScheduleResponse['connections']>;
};
const fixtures = new Map<string, Fixture>();
function add(
    label: string,
    configure: (s: Fixture) => void,
    kind: Parameters<typeof transferMock>[0] = 'fast'
) {
    const schedule = structuredClone(transferMock(kind));
    if (!schedule.connections) throw Error('Showcase must include connections');
    const fixture = { ...schedule, connections: schedule.connections };
    configure(fixture);
    fixtures.set(label, fixture);
}
for (const scenario of transferScenarios) add(scenario, () => {}, scenario);
add('no transfers', (s) => (s.connections = { first: [], second: [] }));
add('no direct', (s) => (s.trains = []));
add('no service', (s) => {
    s.trains = [];
    s.connections = { first: [], second: [] };
});
add('cancel all', (s) => {
    for (const t of [...s.trains, ...s.connections.first])
        t.status = 'cancelled';
});
add('cancel some', (s) => {
    s.trains[1].status = 'cancelled';
    s.connections.first[0].status = 'cancelled';
});
add('direct delay', (s) => {
    s.trains[0].delay = 4;
    s.trains[1].delay = 30;
    s.trains[2].delay = 90;
});
add('missing fares', (s) => {
    delete s.journeyFares;
    for (const t of s.trains) delete t.price;
    for (const t of [...s.connections.first, ...s.connections.second])
        t.calls[0].splice(2);
});
add('zero fares', (s) => {
    s.journeyFares = { express: 0, local: 0, km: 164 };
    for (const t of s.trains) t.price = 0;
});
add('partial fares', (s) => (s.journeyFares = { km: 164 }));
add('bad fare', (s) =>
    Object.assign(s.journeyFares!, { express: 'n/a', local: 310, km: 155 })
);
add('odd trains', (s) => {
    s.connections.first[1].trainType = '自強(3000)';
    s.connections.second[0].trainType = '太魯閣';
    s.trains[1].trainType = '新自強';
});
add('same train', (s) => {
    s.connections.second[0].trainNo = '1100';
});
add('same train pair tie', (s) => {
    const { first, second } = s.connections;
    first[0].calls = [['1210', '10:20', 163, 78.1], ...first[0].calls];
    second[0].calls.push(['1210', '10:27', 278, 86.5]);
    first.pop();
    second.pop();
});
add('same train times tie', (s) => {
    const { first, second } = s.connections;
    first.unshift({ ...first[0], trainNo: '9000' });
    second.unshift({ ...second[0], trainNo: '9001' });
});
add('duplicate direct', (s) => s.trains.unshift({ ...s.trains[1] }));
add('duplicate cancelled', (s) =>
    s.trains.push({ ...s.trains[1], status: 'cancelled' })
);
add('overnight', (s) => {
    s.trains[1].arrivalTime = '01:00';
    s.connections.second[0].anchor = '00:20';
});
add('malformed call', (s) =>
    Object.assign(s.connections.first[0].calls, { 1: null })
);
add('negative delay', (s) => (s.connections.first[0].delay = -1));
add('malformed class', (s) => (s.trains[1].trainType = ''));
add('no originStation', (s) =>
    Reflect.deleteProperty(s.trains[1], 'originStation')
);

// Each seed can be reproduced independently. Include a full day and denser morning clusters.
const classes = [
    '區間',
    '莒光',
    '區間快',
    '自強',
    '自強(3000)',
    '自強(商務專開列車)',
    '普悠瑪',
    '太魯閣',
    '新自強',
    '觀光',
    '復興',
    '自強號',
];
function network(seed: number, size: number) {
    const random = (limit: number) => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return Math.floor((seed / 2 ** 32) * limit);
    };
    return (s: Fixture) => {
        const { first, second } = s.connections;
        for (let i = 0; i < size; i++) {
            const start = size > 100 ? 300 + i * 7 : 520 + random(110);
            const a = start + 10 + random(10),
                b = a + 20 + random(14),
                c = b + 22 + random(20),
                end = c + 40 + random(30);
            first.push({
                trainNo: 'L' + i,
                trainType: classes[random(classes.length)],
                direction: 1,
                anchor: clock(start),
                delay: random(14),
                suspension: random(4) === 0 ? 'origin-stop' : null,
                calls: [
                    ['1020', clock(a), 22, 7.2],
                    ['1080', clock(b), 75, 34.5],
                    ['1210', clock(c), 163, 78.1],
                ],
            });
            second.push({
                trainNo: 'E' + i,
                trainType: classes[random(classes.length)],
                direction: 1,
                anchor: clock(end),
                delay: random(10),
                status: random(4) === 0 ? 'cancelled' : 'unknown',
                calls: [
                    ['1210', clock(c + 5), 278, 86.5],
                    ['1080', clock(b + 10), 406, 130.1],
                    ['1020', clock(a + 14), 480, 157.4],
                ],
            });
            s.trains.push({
                ...s.trains[0],
                trainNo: 'D' + i,
                trainType: classes[random(classes.length)],
                departureTime: clock(start),
                arrivalTime: clock(end + random(50)),
                delay: random(10),
                status: random(4) === 0 ? 'cancelled' : 'delayed',
            });
        }
    };
}
add('full timetable', network(145901, 130));
for (let seed = 145902; seed < 146002; seed++)
    add('seed ' + seed, network(seed, 10));

const times = [
    ['departure', '09:41'],
    ['now', '09:51'],
    ['arrival', '12:05'],
    ['arrival', '11:42'],
    ['lastTrain', '23:59'],
] as const;
function queries(schedule: ScheduleResponse) {
    const { origin, destination, date } = schedule;
    const data = normalizeSchedule(schedule, origin.id, destination.id, date);
    const main = mainLine(origin.id, destination.id);
    const groups = groupCalls(data);
    const fares = {
        ...data.journeyFares,
        local:
            data.journeyFares?.local ??
            data.trains.find(
                (t) => t.trainType.includes('區間') && (t.price ?? 0) > 0
            )?.price ??
            undefined,
    };
    // Compose the same synchronous fare functions as TrainList and TransferFare.
    // Missing leg fares remain unknown here. No follow-up network requests are made.
    function price(t: TrainInfo, card: boolean) {
        if (!t.transfer) return card ? cardPrice([t], fares, main) : t.price;
        const { first, second, viaId } = t.transfer;
        if (card) return cardPrice([first, second], fares, main);
        if (main && first.direction === second.direction) {
            if (
                first.trainType.includes('區間') &&
                second.trainType.includes('區間') &&
                fares.local != null
            )
                return fares.local;
            if (mainLine(origin.id, viaId))
                return (
                    mixedPrice(first, second) ??
                    totalFare(first.price, second.price)
                );
        }
        return totalFare(first.price, second.price);
    }
    const result = [];
    for (const [mode, target] of times)
        for (const card of [true, false])
            for (const wait of [0, 5, 10, 15, 45]) {
                const direct = card
                    ? data.trains.filter(supportsElectronicTicket)
                    : data.trains;
                const plain = buildDisplayState(direct, target, mode);
                const rows = wait
                    ? rankedTrains(
                          direct,
                          groups,
                          target,
                          mode,
                          card,
                          wait,
                          (id) => id
                      )
                    : plain.displayTrains;
                const recommended = wait ? rows[0] : plain.recommendedTrain;
                const expected = [
                    recommended?.trainNo ?? '',
                    ...rows.map((t) =>
                        [
                            t.trainNo,
                            t.departureTime,
                            t.arrivalTime,
                            price(t, card),
                            t.transfer?.wait,
                        ].join('/')
                    ),
                ];
                result.push({ mode, target, card, wait, expected });
            }
    return result;
}

const batch = {
    stations: transferStations,
    fixtures: Array.from(fixtures, ([label, schedule]) => ({
        label,
        schedule,
        queries: queries(schedule),
    })),
};
const dir = mkdtempSync(join(tmpdir(), 'ontrack-parity-'));
try {
    const binary = join(dir, 'transfer-parity');
    execFileSync(
        'xcrun',
        [
            'swiftc',
            '-whole-module-optimization',
            'apps/ios/OnTrack/Models.swift',
            'scripts/tests/TransferParity.swift',
            '-o',
            binary,
        ],
        { cwd: join(import.meta.dir, '..'), stdio: 'inherit' }
    );
    execFileSync(binary, [], {
        input: JSON.stringify(batch),
        stdio: ['pipe', 'inherit', 'inherit'],
    });
} finally {
    rmSync(dir, { recursive: true, force: true });
}
