import { useEffect, useState } from 'react';
import { Share, Split, X } from 'lucide-react';
import { createPortal } from 'react-dom';

import { api, getUserSafeErrorMessage, isShowcaseMode } from '../api/client';
import { storyTransferLeg } from '../fixtures/storyFixtures';
import { useI18n } from '../i18n/useI18n';
import { isAndroid, NativeApp } from '../native/platform';
import { useModal } from '../native/useModal';
import { clock, planTrips, suggestVia, type Trip } from '../transfers';
import type { ScheduleResponse, Station } from '../types';
import type { TimeMode } from './TimeSelector';
import { parseTrainType } from './TrainList';
import { TrainListSkeleton } from './TrainListSkeleton';

import './TransferPlanner.css';

interface Props {
    stations: Station[];
    originId: string;
    destId: string;
    date: string;
    time: string;
    mode: TimeMode;
    ticketOnly: boolean;
}

export function TransferPlanner(props: Props) {
    const [open, setOpen] = useState(false);
    const { language, t } = useI18n();
    const modal = useModal(open, () => setOpen(false));
    const title = language === 'en' ? 'Transfers' : '轉乘';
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
                            <Planner {...props} />
                        </section>
                    </div>,
                    document.body
                )}
        </>
    );
}

function Planner(props: Props) {
    const { stations, originId, destId, date, time, mode } = props;
    const { language } = useI18n();
    const en = language === 'en';
    const name = (s: Station) => (en ? s.nameEn || s.name : s.name);
    const origin = stations.find((s) => s.id === originId)!;
    const dest = stations.find((s) => s.id === destId)!;
    const choices = stations.filter((s) => s !== origin && s !== dest);
    const [viaId, setVia] = useState(
        () => suggestVia(origin, dest, choices).id
    );
    const via = choices.find((s) => s.id === viaId) ?? choices[0];
    const [view, setView] = useState(0);
    const [minimum, setMinimum] = useState(10);
    const views = en
        ? ['Compare', 'Radar', 'Buffer', 'Timeline', 'Build']
        : ['混合班表', '接車雷達', '換車時間', '時間軸', '接龍選車'];
    return (
        <div className='transfer-content'>
            <div className='transfer-row'>
                <strong>
                    {name(origin)} → {name(dest)}
                </strong>
                <small>
                    {date} ·{' '}
                    {mode === 'lastTrain'
                        ? en
                            ? 'Last'
                            : '末班'
                        : `${time} ${mode === 'arrival' ? (en ? 'arrive by' : '前抵達') : en ? 'depart' : '出發'}`}
                </small>
            </div>
            <label className='transfer-row'>
                {en ? 'Change at' : '換車站'}
                <select value={via.id} onChange={(e) => setVia(e.target.value)}>
                    {choices.map((s) => (
                        <option key={s.id} value={s.id}>
                            {name(s)}
                        </option>
                    ))}
                </select>
            </label>
            <div className='transfer-tabs'>
                {views.map((label, i) => (
                    <button
                        key={label}
                        aria-pressed={view === i}
                        onClick={() => setView(i)}
                    >
                        {label}
                    </button>
                ))}
            </div>
            {view === 2 && (
                <label className='transfer-row'>
                    {en ? 'Minimum wait' : '至少預留'}{' '}
                    <input
                        type='range'
                        min={5}
                        max={60}
                        step={5}
                        value={minimum}
                        onChange={(e) => setMinimum(Number(e.target.value))}
                    />
                    {minimum} {en ? 'min' : '分'}
                </label>
            )}
            <Results
                key={via.id}
                {...props}
                viaId={via.id}
                names={[name(origin), name(via), name(dest)]}
                view={view}
                minimum={view === 2 ? minimum : 5}
            />
        </div>
    );
}

function Results({
    originId,
    destId,
    date,
    time,
    mode,
    ticketOnly,
    viaId,
    names,
    view,
    minimum,
}: Props & { viaId: string; names: string[]; view: number; minimum: number }) {
    const { language, t } = useI18n();
    const en = language === 'en';
    const [data, setData] = useState<ScheduleResponse[]>();
    const [error, setError] = useState('');
    const [retry, setRetry] = useState(0);
    const [feeder, setFeeder] = useState('');
    const [notice, setNotice] = useState('');
    useEffect(() => {
        let stopped = false;
        let timer: number;
        async function load() {
            try {
                const schedules = await Promise.all(
                    [
                        [originId, destId],
                        [originId, viaId],
                        [viaId, destId],
                    ].map(([from, to]) => api.getSchedule(from, to, date))
                );
                if (stopped) return;
                if (
                    schedules.some(
                        (s) => s.meta?.scheduleCacheStatus === 'warming'
                    )
                ) {
                    timer = window.setTimeout(load, 4000);
                    return;
                }
                if (isShowcaseMode()) {
                    schedules[1] = storyTransferLeg(schedules[1], 'first');
                    schedules[2] = storyTransferLeg(schedules[2], 'second');
                }
                setData(schedules);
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
    }, [originId, destId, date, viaId, retry, t]);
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
    if (!data) return <TrainListSkeleton showLabel={false} />;
    const trips = planTrips(
        data[0].trains,
        data[1].trains,
        data[2].trains,
        time,
        mode,
        ticketOnly,
        minimum
    );
    const bestDirect = trips.find((r) => !r.second);
    const changes = trips.filter((r) => r.second);
    const feeders = [
        ...new Map(changes.map((r) => [r.first.trainNo, r.first])).values(),
    ];
    const selected = feeders.find((f) => f.trainNo === feeder) ?? feeders[0];
    const label = (train: Trip['first']) =>
        parseTrainType(train.trainType, language) + ' ' + train.trainNo;
    const mins = (m: number) => m + (en ? ' min' : ' 分');
    const seen = new Set<string>();
    const rows = (view === 0 ? trips : changes)
        .filter((r) => {
            if (view === 4) return r.first === selected;
            const key = r.first.trainNo + (r.second ? '-change' : '-direct');
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .slice(0, view === 4 ? undefined : 20);
    const earliest = Math.min(...rows.map((r) => r.start));
    const span = Math.max(...rows.map((r) => r.end)) - earliest;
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
    return (
        <>
            <small>
                {en
                    ? 'Same day · Change in ' +
                      minimum +
                      '–120 min · Times include known delays'
                    : '當日換車 ' + minimum + '–120 分 · 時間含已知誤點'}
            </small>
            {view === 0 &&
                bestDirect &&
                changes.length > 0 &&
                mode !== 'lastTrain' &&
                mode !== 'arrival' && (
                    <div className='transfer-comparison'>
                        {[bestDirect, changes[0]].map((r) => (
                            <div key={r.second ? 'transfer' : 'direct'}>
                                <small>
                                    {r.second
                                        ? (en ? 'Via ' : '經 ') + names[1]
                                        : en
                                          ? 'Direct'
                                          : '直達'}
                                </small>
                                <strong>
                                    {clock(r.end)} {en ? 'arrival' : '抵達'}
                                </strong>
                            </div>
                        ))}
                    </div>
                )}
            {view === 3 && rows.length > 0 && (
                <div className='transfer-row'>
                    <small>{clock(earliest)}</small>
                    <small>
                        {en
                            ? 'First · Wait · Second'
                            : '首班車 · 候車 · 接續班次'}
                    </small>
                    <small>{clock(earliest + span)}</small>
                </div>
            )}
            {!changes.length && (
                <p role='status'>
                    {en
                        ? 'No connections. Try another station or time.'
                        : '沒有符合的轉乘，請改選換車站或時間。'}
                </p>
            )}
            {view === 4 && selected && (
                <label className='transfer-row'>
                    {en ? 'First train' : '第一班車'}
                    <select
                        value={selected.trainNo}
                        onChange={(e) => setFeeder(e.target.value)}
                    >
                        {feeders.map((f) => (
                            <option key={f.trainNo} value={f.trainNo}>
                                {f.departureTime} {label(f)}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            {notice && <small role='status'>{notice}</small>}
            {rows.map((r) => {
                const { first, second, start, end, reach, wait } = r;
                const next =
                    view === 1
                        ? changes
                              .filter((x) => x.first === first && x.wait > wait)
                              .sort((a, b) => a.wait - b.wait)[0]
                        : undefined;
                const legs = [
                    `${clock(start)} ${names[0]} → ${clock(reach)} ${second ? names[1] : names[2]} · ${label(first)}`,
                ];
                if (second)
                    legs.push(
                        `${clock(reach + wait)} ${names[1]} → ${clock(end)} ${names[2]} · ${label(second)}`
                    );
                return (
                    <details
                        className='transfer-trip'
                        key={first.trainNo + '-' + second?.trainNo}
                    >
                        <summary>
                            {view === 1 && (
                                <div className='transfer-radar'>
                                    <strong>{mins(wait)}</strong>
                                    {first.status === 'unknown' ||
                                    second?.status === 'unknown'
                                        ? en
                                            ? 'Scheduled gap'
                                            : '依時刻估算'
                                        : en
                                          ? 'Estimated gap'
                                          : '預估換車時間'}
                                    {next && (
                                        <small>
                                            {en ? 'Backup' : '備用'}{' '}
                                            {clock(reach + next.wait)} ·{' '}
                                            {label(next.second!)}
                                        </small>
                                    )}
                                </div>
                            )}
                            <div className='transfer-row'>
                                <strong>
                                    {clock(start)} → {clock(end)}
                                </strong>
                                <span>{mins(end - start)}</span>
                            </div>
                            {view === 3 && (
                                <div
                                    className='transfer-track'
                                    style={{
                                        marginLeft:
                                            ((start - earliest) / span) * 100 +
                                            '%',
                                        width:
                                            ((end - start) / span) * 100 + '%',
                                    }}
                                >
                                    <i style={{ flex: reach - start }} />
                                    <i style={{ flex: wait }} />
                                    <i style={{ flex: end - reach - wait }} />
                                </div>
                            )}
                            <div className='transfer-row'>
                                <span>
                                    {label(first)}{' '}
                                    {second && ' → ' + label(second)}
                                </span>
                                <b
                                    className={
                                        second && wait < 10 ? 'tight' : ''
                                    }
                                >
                                    {second
                                        ? (en ? 'Wait ' : '等 ') + mins(wait)
                                        : en
                                          ? 'Direct'
                                          : '直達'}
                                </b>
                            </div>
                        </summary>
                        {legs.map((l) => (
                            <p key={l}>{l}</p>
                        ))}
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
        </>
    );
}
