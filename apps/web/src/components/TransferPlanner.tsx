import { useEffect, useState } from 'react';
import { Share, Split, X } from 'lucide-react';
import { createPortal } from 'react-dom';

import {
    api,
    getUserSafeErrorMessage,
    isShowcaseMode,
    transferScenario,
} from '../api/client';
import { storyTransferLeg, transferScenarios } from '../fixtures/storyFixtures';
import { useI18n } from '../i18n/useI18n';
import { isAndroid, NativeApp } from '../native/platform';
import { useModal } from '../native/useModal';
import {
    clock,
    compareTrips,
    fallbackHubs,
    groupCalls,
    minutes,
    type Interchange,
} from '../transfers';
import type { Station, TrainInfo } from '../types';
import type { TimeMode } from './TimeSelector';
import { parseTrainType } from './TrainList';
import { TrainListSkeleton } from './TrainListSkeleton';

import './TransferPlanner.css';

interface Props {
    onDirect: (train: TrainInfo) => void;
    selected: TrainInfo | null;
    stations: Station[];
    originId: string;
    destId: string;
    date: string;
    time: string;
    mode: TimeMode;
    ticketOnly: boolean;
}

export function TransferPlanner(props: Props) {
    const [open, setOpen] = useState(() => Boolean(transferScenario()));
    const { language, t } = useI18n();
    const modal = useModal(open, () => setOpen(false));
    const latest = props.mode === 'arrival' || props.mode === 'lastTrain';
    const title =
        language === 'en'
            ? latest
                ? 'Can I leave later?'
                : 'Check faster routes'
            : latest
              ? '轉乘能晚點出發嗎？'
              : '轉乘會更快嗎？';
    return (
        <>
            <button
                className='transfer-launch'
                onClick={() => setOpen(true)}
                aria-haspopup='dialog'
            >
                <Split size={16} />
                {title}
            </button>
            {open &&
                createPortal(
                    <div
                        className='settings-backdrop'
                        onClick={(e) => {
                            if (e.target === e.currentTarget) setOpen(false);
                        }}
                    >
                        <section
                            ref={modal}
                            className='settings-sheet transfer-sheet'
                            role='dialog'
                            aria-modal='true'
                            aria-label={title}
                        >
                            <header className='settings-header'>
                                <h2>{title}</h2>
                                <button
                                    className='settings-close'
                                    onClick={() => setOpen(false)}
                                    aria-label={t('common.close')}
                                >
                                    <X />
                                </button>
                            </header>
                            <Planner
                                {...props}
                                onDirect={(train) => {
                                    props.onDirect(train);
                                    setOpen(false);
                                }}
                            />
                        </section>
                    </div>,
                    document.body
                )}
        </>
    );
}

interface Search {
    direct: TrainInfo[];
    groups: Interchange[];
    limited: boolean;
}

function Planner({
    stations,
    originId,
    destId,
    date,
    time,
    mode,
    ticketOnly,
    selected,
    onDirect,
}: Props) {
    const { language, t } = useI18n();
    const mock = transferScenario();
    const en = language === 'en';
    const name = (id: string) => {
        const s = stations.find((s) => s.id === id);
        return (en ? s?.nameEn : s?.name) || s?.name || id;
    };
    const [minimum, setMinimum] = useState(5);
    const [data, setData] = useState<Search>();
    const [error, setError] = useState('');
    const [retry, setRetry] = useState(0);
    const [notice, setNotice] = useState('');
    useEffect(() => {
        let stopped = false;
        let timer: number;
        async function load() {
            try {
                const schedule = await api.getSchedule(originId, destId, date, {
                    connections: true,
                });
                if (stopped) return;
                if (schedule.meta?.scheduleCacheStatus === 'warming') {
                    timer = window.setTimeout(load, 4000);
                    return;
                }
                const result: Search = {
                    direct: schedule.trains,
                    groups: groupCalls(schedule),
                    limited: false,
                };
                if (!schedule.connections) {
                    const choices = stations.filter(
                        (s) => s.id !== originId && s.id !== destId
                    );
                    if (isShowcaseMode()) {
                        result.groups = [
                            {
                                id: choices[0].id,
                                first: storyTransferLeg(schedule, 'first')
                                    .trains,
                                second: storyTransferLeg(schedule, 'second')
                                    .trains,
                            },
                        ];
                    } else {
                        // Older API deployments only expose station pairs. Keep the search
                        // bounded and label the coverage instead of claiming a network-wide result.
                        result.limited = true;
                        const hubs = fallbackHubs(
                            schedule.origin,
                            schedule.destination,
                            choices
                        );
                        const pairs = await Promise.all(
                            hubs.map(async ({ id }) => {
                                const [a, b] = await Promise.all([
                                    api.getSchedule(originId, id, date),
                                    api.getSchedule(id, destId, date),
                                ]);
                                return {
                                    id,
                                    first: a.trains,
                                    second: b.trains,
                                    warming: [a, b].some(
                                        (s) =>
                                            s.meta?.scheduleCacheStatus ===
                                            'warming'
                                    ),
                                };
                            })
                        );
                        if (stopped) return;
                        if (pairs.some((pair) => pair.warming)) {
                            timer = window.setTimeout(load, 4000);
                            return;
                        }
                        result.groups = pairs;
                    }
                }
                setData(result);
                timer = window.setTimeout(load, 300000);
            } catch (err) {
                if (!stopped)
                    setError(
                        getUserSafeErrorMessage(
                            err,
                            t,
                            'error.failedToLoadSchedule'
                        )
                    );
            }
        }
        void load();
        return () => {
            stopped = true;
            window.clearTimeout(timer);
        };
    }, [originId, destId, date, stations, retry, t]);
    async function share(text: string) {
        try {
            if (isAndroid()) await NativeApp.share({ text });
            else if (navigator.share) await navigator.share({ text });
            else {
                await navigator.clipboard.writeText(text);
                setNotice(en ? 'Copied' : '已複製');
            }
        } catch (err) {
            if (!(err instanceof Error && err.name === 'AbortError'))
                setNotice(en ? 'Share failed' : '分享失敗');
        }
    }
    if (error)
        return (
            <button
                onClick={() => {
                    setError('');
                    setRetry(retry + 1);
                }}
            >
                {error} · {en ? 'Retry' : '重試'}
            </button>
        );
    if (!data)
        return (
            <div className='transfer-content'>
                <p>{en ? 'Checking connections…' : '正在比對轉乘班次…'}</p>
                <TrainListSkeleton showLabel={false} />
            </div>
        );
    const { baseline, alternatives, gains, latest } = compareTrips(
        data.direct,
        data.groups,
        time,
        mode,
        ticketOnly,
        minimum
    );
    const best = alternatives[0];
    const label = (train: TrainInfo) =>
        parseTrainType(train.trainType, language) + ' ' + train.trainNo;
    const mins = (m: number) => m + (en ? ' min' : ' 分');
    const benefit = (n: number) =>
        latest
            ? en
                ? 'Leave ' + mins(n) + ' later'
                : '晚 ' + mins(n) + ' 出發'
            : en
              ? 'Arrive ' + mins(n) + ' earlier'
              : '早 ' + mins(n) + ' 抵達';
    const headline = best
        ? baseline
            ? benefit(gains(best))
            : en
              ? 'One change available'
              : '轉乘一次可抵達'
        : baseline
          ? en
              ? 'Keep it direct'
              : '搭直達車就好'
          : en
            ? 'No matching journeys'
            : '查無符合時間的班次';
    const fastest = best ?? baseline;
    const selectedEnd = selected
        ? minutes(selected.arrivalTime) + (selected.delay ?? 0)
        : 0;
    return (
        <div className='transfer-content'>
            {mock && (
                <div className='transfer-mocks'>
                    <nav aria-label={en ? 'Mock scenarios' : '模擬情境'}>
                        <small>{en ? 'Demo' : '模擬'}</small>
                        {transferScenarios.map((key, i) => (
                            <a
                                key={key}
                                href={'?showcase=1&transfer=' + key}
                                aria-current={mock === key ? 'page' : undefined}
                            >
                                {
                                    (en
                                        ? ['Transfer', 'Delay', 'Direct']
                                        : ['轉乘較快', '首班誤點', '直達較快'])[
                                        i
                                    ]
                                }
                            </a>
                        ))}
                    </nav>
                    {mock === 'delay' && (
                        <small>
                            {en
                                ? 'Train 1100 is 4 min late. Only 3 min remain at Banqiao.'
                                : '1100 次誤點 4 分鐘，板橋只剩 3 分鐘換車。'}
                        </small>
                    )}
                </div>
            )}
            <div className='transfer-row'>
                <strong>
                    {name(originId)} → {name(destId)}
                </strong>
                <small>
                    {date} ·{' '}
                    {mode === 'lastTrain'
                        ? en
                            ? 'Last'
                            : '末班'
                        : `${time} ${latest ? (en ? 'arrive by' : '前抵達') : en ? 'depart' : '出發'}`}
                </small>
            </div>
            <div className='transfer-verdict' aria-live='polite'>
                <strong>{headline}</strong>
                {best ? (
                    <span>
                        {en ? 'Change at ' : '在 '}
                        {name(best.via!)}
                        {en ? ' · ' : ' 換車 · '}
                        {en ? 'Wait ' : '等 '}
                        {mins(best.wait)}
                    </span>
                ) : (
                    baseline && (
                        <span>
                            {en
                                ? latest
                                    ? 'No connection leaves later.'
                                    : 'No faster connection found.'
                                : latest
                                  ? '沒有能更晚出發的轉乘。'
                                  : '沒有找到更早抵達的轉乘。'}
                        </span>
                    )
                )}
                {baseline && (
                    <div className='transfer-row'>
                        <span>
                            {en ? 'Best direct' : '最佳直達'} ·{' '}
                            {label(baseline.first)}
                        </span>
                        <b>
                            {clock(baseline.start)} → {clock(baseline.end)}
                        </b>
                    </div>
                )}
                {!latest &&
                    selected &&
                    fastest &&
                    selectedEnd > fastest.end &&
                    selected.trainNo !== baseline?.first.trainNo && (
                        <small>
                            {en ? 'Compared with ' : '比已選的 '}
                            {label(selected)} ({clock(selectedEnd)}) ·{' '}
                            {benefit(selectedEnd - fastest.end)}
                        </small>
                    )}
            </div>
            {!best &&
                baseline &&
                baseline.first.trainNo !== selected?.trainNo && (
                    <button
                        className='transfer-choose'
                        onClick={() => onDirect(baseline.first)}
                    >
                        {en ? 'Select ' : '改搭 '}
                        {label(baseline.first)}
                    </button>
                )}
            {alternatives.map((trip, i) => {
                const { first, second, start, reach, end, wait, via } = trip;
                const stop = name(via!);
                const legs = [
                    `${clock(start)} ${name(originId)} → ${clock(reach)} ${stop} · ${label(first)}`,
                    `${clock(reach + wait)} ${stop} → ${clock(end)} ${name(destId)} · ${label(second!)}`,
                ];
                return (
                    <details
                        open={i === 0}
                        key={first.trainNo + '-' + second!.trainNo + '-' + via}
                        className='transfer-trip'
                    >
                        <summary>
                            <div className='transfer-row'>
                                <strong>
                                    {clock(start)} → {clock(end)}
                                </strong>
                                <b>
                                    {i && baseline
                                        ? benefit(gains(trip))
                                        : mins(end - start)}
                                </b>
                            </div>
                            <div className='transfer-track'>
                                <i style={{ flex: reach - start }} />
                                <i style={{ flex: wait }} />
                                <i style={{ flex: end - reach - wait }} />
                            </div>
                            <div className='transfer-row'>
                                <span>
                                    {label(first)} → {label(second!)}
                                </span>
                                <span>
                                    {stop} · {mins(wait)}
                                </span>
                            </div>
                        </summary>
                        <p>{legs[0]}</p>
                        <b className={wait < 10 ? 'tight' : ''}>
                            {wait < 10
                                ? en
                                    ? 'Tight connection · '
                                    : '換車時間較短 · '
                                : en
                                  ? 'Change trains · '
                                  : '換車 · '}
                            {mins(wait)}
                        </b>
                        <p>{legs[1]}</p>
                        <button
                            className='transfer-launch'
                            onClick={() => share([date, ...legs].join('\n'))}
                        >
                            <Share size={16} />
                            {en ? 'Share' : '分享行程'}
                        </button>
                    </details>
                );
            })}
            <label className='transfer-row'>
                {en ? 'Minimum wait' : '至少預留'}
                <input
                    type='range'
                    min={5}
                    max={60}
                    step={5}
                    value={minimum}
                    onChange={(e) => setMinimum(Number(e.target.value))}
                />
                {mins(minimum)}
            </label>
            {notice && <small role='status'>{notice}</small>}
            <small>
                {en
                    ? 'Same day · One change · Up to 120 min wait · Includes known delays'
                    : '限當日轉乘一次，候車最多 120 分鐘，已計入已知誤點。'}
            </small>
            {data.limited && (
                <small>
                    {en ? 'Checked only: ' : '本次僅比對 '}
                    {data.groups.map((g) => name(g.id)).join('、')}
                </small>
            )}
        </div>
    );
}
