import type { ScheduleResponse, Station, TrainInfo } from '../types';

export const storyStations: Station[] = [
    {
        id: '1000',
        name: '臺北',
        nameEn: 'Taipei',
        lat: 25.04792,
        lon: 121.51708,
    },
    {
        id: '1020',
        name: '板橋',
        nameEn: 'Banqiao',
        lat: 25.01428,
        lon: 121.46388,
    },
    {
        id: '3300',
        name: '臺中',
        nameEn: 'Taichung',
        lat: 24.13678,
        lon: 120.68501,
    },
];

export const storyTrains: TrainInfo[] = [
    {
        trainNo: '123',
        terminusId: '3300',
        trainType: '自強',
        direction: 0,
        originStation: '臺北',
        destinationStation: '臺中',
        departureTime: '09:12',
        arrivalTime: '11:28',
        tripLine: 1,
        price: 500,
        delay: 0,
        status: 'on-time',
    },
    {
        trainNo: '125',
        terminusId: '3300',
        trainType: '自強',
        direction: 0,
        originStation: '臺北',
        destinationStation: '臺中',
        departureTime: '09:42',
        arrivalTime: '11:58',
        tripLine: 1,
        price: 500,
        delay: 6,
        status: 'delayed',
    },
    {
        trainNo: '127',
        terminusId: '3300',
        trainType: '區間快',
        direction: 0,
        originStation: '臺北',
        destinationStation: '臺中',
        departureTime: '10:05',
        arrivalTime: '12:47',
        tripLine: 2,
        price: 322,
        delay: 0,
        status: 'on-time',
    },
];

export const storySchedule: ScheduleResponse = {
    date: '2026-06-19',
    journeyFares: { km: 164.6, local: 322, express: 440 },
    origin: storyStations[0],
    destination: storyStations[2],
    trains: storyTrains,
};

// Matches iOS APIClient.showcaseTrains for cross-platform screenshot comparisons.
export const nativeStoryStations: Station[] = [
    storyStations[0],
    storyStations[1],
    {
        id: '1210',
        name: '新竹',
        nameEn: 'Hsinchu',
        lat: 24.8017,
        lon: 120.9717,
    },
    storyStations[2],
];
export const nativeStorySchedule: ScheduleResponse = {
    ...storySchedule,
    journeyFares: { km: 78.1, local: 163, express: 193 },
    origin: nativeStoryStations[0],
    destination: nativeStoryStations[2],
    trains: [
        ['124', '區間快', '09:20', '10:38', 2, 322, 0],
        ['125', '區間', '09:38', '10:54', 1, 322, 4],
        ['126', '自強', '09:54', '11:10', 1, 500, 0],
        ['127', '區間', '10:08', '11:26', 1, 322, 0],
        ['128', '自強', '10:22', '11:38', 1, 500, 0],
        ['129', '區間', '10:38', '11:56', 2, 322, 0],
    ].map((row) => ({
        trainNo: String(row[0]),
        terminusId: '1210',
        trainType: String(row[1]),
        departureTime: String(row[2]),
        arrivalTime: String(row[3]),
        tripLine: Number(row[4]),
        price: Number(row[5]),
        delay: Number(row[6]),
        direction: 0,
        originStation: '1000',
        destinationStation: '1210',
        status: row[6] ? 'delayed' : 'on-time',
    })),
};

// Development-only caller in APIClient uses the same states as native showcase data.
export function withServiceScenario(
    schedule: ScheduleResponse,
    scenario: string | null
): ScheduleResponse {
    return {
        ...schedule,
        meta: {
            scheduleCacheStatus: 'hit',
            scheduleSnapshotFetchedAt: '2026-11-15T01:40:00.000Z',
            liveDataStatus: 'fresh',
            liveDataFetchedAt: null,
            liveDataAgeSeconds: 0,
        },
        trains: schedule.trains.map((train) => {
            const target =
                scenario === 'all' ||
                scenario === 'unavailable' ||
                train.trainNo === '125';
            if (!target) return train;
            const suspension: TrainInfo['suspension'] =
                scenario === 'cancelled' || scenario === 'all'
                    ? 'full'
                    : scenario === 'endpoint'
                      ? 'destination-stop'
                      : scenario === 'partial'
                        ? 'partial'
                        : scenario === 'unknown' || scenario === 'unavailable'
                          ? 'unknown'
                          : null;
            return {
                ...train,
                suspension,
                suspendedStations:
                    scenario === 'partial'
                        ? ['板橋']
                        : scenario === 'endpoint'
                          ? ['新竹']
                          : [],
                status:
                    suspension === 'full' || suspension === 'destination-stop'
                        ? 'cancelled'
                        : suspension
                          ? 'unknown'
                          : train.status,
            };
        }),
    };
}

// Both halves of a showcase connection must have independent train numbers.
export function storyTransferLeg(
    schedule: ScheduleResponse,
    leg: 'first' | 'second'
) {
    const times =
        leg === 'first'
            ? [
                  ['09:45', '09:55'],
                  ['10:05', '10:15'],
              ]
            : [
                  ['10:02', '11:45'],
                  ['10:26', '12:05'],
                  ['10:55', '12:40'],
              ];
    return {
        ...schedule,
        trains: times.map(([departureTime, arrivalTime], i) => ({
            ...schedule.trains[0],
            trainNo: String((leg === 'first' ? 1100 : 130) + i),
            departureTime,
            arrivalTime,
            trainType: leg === 'first' ? '區間' : '自強',
            price: leg === 'first' ? 20 : 470,
        })),
    };
}

export const transferStations: Station[] = [
    ...nativeStoryStations,
    ...[
        ['1010', '萬華', 'Wanhua'],
        ['1040', '樹林', 'Shulin'],
        ['1080', '桃園', 'Taoyuan'],
        ['1100', '中壢', 'Zhongli'],
        ['1120', '楊梅', 'Yangmei'],
        ['1190', '竹北', 'Zhubei'],
        ['1250', '竹南', 'Zhunan'],
        ['3160', '苗栗', 'Miaoli'],
        ['3230', '豐原', 'Fengyuan'],
        ['4400', '高雄', 'Kaohsiung'],
        ['5000', '屏東', 'Pingtung'],
    ].map(([id, name, nameEn]) => ({ id, name, nameEn })),
];
export const transferScenarios = ['fast', 'delay', 'direct'] as const;
export type TransferScenario = (typeof transferScenarios)[number];

// A seven-minute Banqiao connection loses to Hsinchu after a four-minute delay.
export function transferMock(scenario: TransferScenario): ScheduleResponse {
    const express = scenario === 'direct';
    const delay = scenario === 'delay' ? 4 : 0;
    return {
        ...storySchedule,
        trains: [
            {
                ...storyTrains[0],
                trainNo: '2173',
                trainType: '區間',
                departureTime: '09:43',
                arrivalTime: '13:15',
                price: 322,
            },
            {
                ...storyTrains[0],
                trainNo: '131',
                terminusId: '4400',
                departureTime: '10:00',
                arrivalTime: express ? '11:40' : '12:04',
            },
            storyTrains[2],
        ],
        connections: {
            first: [
                {
                    trainNo: '1100',
                    terminusId: '1210',
                    stopIds: ['1010', '1020'],
                    trainType: '區間',
                    direction: 1,
                    anchor: '09:45',
                    delay,
                    calls: [['1020', '09:55', 22, 7.2]],
                },
                {
                    trainNo: '1135',
                    terminusId: '3160',
                    stopIds: [
                        '1010',
                        '1020',
                        '1040',
                        '1080',
                        '1100',
                        '1120',
                        '1190',
                        '1210',
                    ],
                    trainType: '區間快',
                    direction: 1,
                    anchor: '09:50',
                    delay: 0,
                    calls: [['1210', '10:48', 163, 78.1]],
                },
            ],
            second: [
                {
                    trainNo: '130',
                    terminusId: '4400',
                    stopIds: [
                        '3230',
                        '3160',
                        '1250',
                        '1210',
                        '1100',
                        '1080',
                        '1020',
                    ],
                    trainType: '自強',
                    direction: 1,
                    anchor: '11:45',
                    delay: 0,
                    calls: [['1020', '10:02', 480, 157.4]],
                },
                {
                    trainNo: '137',
                    terminusId: '5000',
                    stopIds: ['3230', '3160', '1250', '1210'],
                    trainType: '自強',
                    direction: 1,
                    anchor: '11:56',
                    delay: 0,
                    calls: [['1210', '11:03', 278, 86.5]],
                },
            ],
        },
    };
}
