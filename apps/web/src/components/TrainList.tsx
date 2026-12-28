import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';

import { api, getUserSafeErrorMessage } from '../api/client';
import { loadConnections } from '../api/connections';
import { cardPrice, mainLine } from '../fares';
import { useI18n } from '../i18n/useI18n';
import {
    isAndroid,
    NativeApp,
    selectionFeedback,
    type AppearanceMode,
} from '../native/platform';
import {
    canBoardTrain,
    isJourneyCancelled,
    supportsElectronicTicket,
} from '../trainEligibility';
import {
    expireBoard,
    nextExpiry,
    predictionDeadline,
    scheduleNotice,
    type Board,
} from '../predictions';
import { rankedTrains } from '../transfers';
import type { JourneyFares, Station, TrainInfo } from '../types';
import type { TimeMode } from './TimeSelector';
import { TrainListSkeleton } from './TrainListSkeleton';
import { TransferFare } from './TransferFare';
import { TransferFilter, type TransferFilterProps } from './TransferFilter';
import { TransferTimeline } from './TransferTimeline';

import './TrainList.css';

const SCHEDULE_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const SCHEDULE_WARMING_RETRY_MS = 4 * 1000;

/**
 * Chinese → English abbreviated train type mapping.
 * Based on official Taiwan Railway service classes.
 */
const TRAIN_TYPE_EN: Record<string, string> = {
    自強: 'TC', // Tze-Chiang
    莒光: 'CK', // Chu-Kuang
    區間: 'Local',
    區間快: 'F.Local', // Fast Local
    太魯閣: 'Taroko',
    普悠瑪: 'Puyuma',
    新自強: 'N.TC', // New Tze-Chiang (EMU3000)
};

const PRIMARY_TRAIN_TYPES = new Set(['自強', '太魯閣', '普悠瑪', '新自強']);

function getTrainTypeBase(trainType: string): string {
    return trainType.split('(')[0].replace(/號$/, '');
}

/**
 * Parse train type to extract simple term, with optional English mapping.
 * Examples (zh-TW): "自強(商務專開列車)" → "自強"
 * Examples (en):    "自強(商務專開列車)" → "TC"
 */
export function parseTrainType(trainType: string, lang?: string): string {
    const base = getTrainTypeBase(trainType);
    if (lang === 'en') {
        return TRAIN_TYPE_EN[base] ?? base;
    }
    return base;
}

type TrainTypeEmphasis = 'neutral' | 'mixed' | 'primary';

function getTrainTypeEmphasis(trainType: string): TrainTypeEmphasis {
    const base = getTrainTypeBase(trainType);

    if (PRIMARY_TRAIN_TYPES.has(base)) {
        return 'primary';
    }

    if (base === '區間快') {
        return 'mixed';
    }

    return 'neutral';
}

function directionLabel(
    train: TrainInfo,
    language: string,
    stationName?: (id: string) => string
) {
    const terminus = train.terminusId && stationName?.(train.terminusId);
    return terminus && terminus !== train.terminusId
        ? (language === 'en' ? 'to ' : '往') + terminus
        : '';
}

function TrainIdentifier({
    train,
    language,
    stationName,
}: {
    stationName?: (id: string) => string;
    train: TrainInfo;
    language: string;
}) {
    const emphasis = getTrainTypeEmphasis(train.trainType);
    const direction = directionLabel(train, language, stationName);
    return (
        <span className='train-card-identifier'>
            <span className={`train-card-type train-card-type-${emphasis}`}>
                {parseTrainType(train.trainType, language)}
            </span>{' '}
            {train.trainNo}
            {direction && <span className='train-direction'> {direction}</span>}
        </span>
    );
}

/** Add minutes to a HH:mm time string */
export function addMinutes(time: string, minutes: number): string {
    const [h, m] = time.split(':').map(Number);
    const total = h * 60 + m + minutes;
    const newH = Math.floor(total / 60) % 24;
    const newM = total % 60;
    return `${String(newH).padStart(2, '0')}:${String(newM).padStart(2, '0')}`;
}

function timeToMinutes(time: string): number {
    const [h, m] = time.split(':').map(Number);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : 24 * 60;
}

function getEffectiveDepartureMinutes(train: TrainInfo): number {
    return (
        timeToMinutes(train.departureTime) +
        (canBoardTrain(train) ? (train.delay ?? 0) : 0)
    );
}

/** Calculate trip duration in minutes between two HH:mm strings */
function getTripMinutes(departure: string, arrival: string): number {
    if (departure === '--:--' || arrival === '--:--') return NaN;
    const [dh, dm] = departure.split(':').map(Number);
    const [ah, am] = arrival.split(':').map(Number);
    let diff = ah * 60 + am - (dh * 60 + dm);
    if (diff < 0) diff += 24 * 60; // crosses midnight
    return diff;
}

function formatDuration(minutes: number): string {
    if (!Number.isFinite(minutes)) return '—';
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    if (h === 0) return `${m}m`;
    return m === 0 ? `${h}h` : `${h}h${m}m`;
}

function formatPrice(price?: number | null): string | null {
    return price == null ? null : `NT$${price.toLocaleString('en-US')}`;
}

export function buildDisplayState(
    trains: TrainInfo[],
    targetTime: string,
    timeMode: TimeMode
) {
    const targetTimeMinutes = timeToMinutes(targetTime);
    const getComparisonMinutes =
        timeMode === 'arrival'
            ? (train: TrainInfo) => timeToMinutes(train.arrivalTime)
            : getEffectiveDepartureMinutes;
    const orderedTrains = trains
        .filter((train) => canBoardTrain(train) || isJourneyCancelled(train))
        .sort((a, b) => getComparisonMinutes(a) - getComparisonMinutes(b));

    function result(
        window: TrainInfo[],
        candidates: TrainInfo[],
        preferLast = false
    ) {
        const eligible = window.filter(canBoardTrain);
        const fallback = candidates.filter(canBoardTrain);
        const recommendedTrain =
            (preferLast
                ? (eligible.at(-1) ?? fallback.at(-1))
                : (eligible[0] ?? fallback[0])) ?? null;
        const displayTrains =
            recommendedTrain && !window.includes(recommendedTrain)
                ? [...window, recommendedTrain].sort(
                      (a, b) =>
                          getComparisonMinutes(a) - getComparisonMinutes(b)
                  )
                : window;
        return { displayTrains, recommendedTrain };
    }

    if (timeMode === 'arrival') {
        const firstLateArrivalIndex = orderedTrains.findIndex(
            (train) => getComparisonMinutes(train) > targetTimeMinutes
        );
        const latestArrivalIndex =
            firstLateArrivalIndex === -1
                ? orderedTrains.length - 1
                : firstLateArrivalIndex - 1;
        if (latestArrivalIndex === -1) {
            const displayTrains = orderedTrains.slice(0, 3);

            return result(displayTrains, orderedTrains);
        }

        const start = Math.max(0, latestArrivalIndex - 2);
        const displayTrains = orderedTrains.slice(
            start,
            latestArrivalIndex + 1
        );

        return result(
            displayTrains,
            orderedTrains.slice(0, latestArrivalIndex + 1),
            true
        );
    }
    const nextCatchableTrainIndex = orderedTrains.findIndex(
        (train) =>
            getEffectiveDepartureMinutes(train) >= targetTimeMinutes ||
            (timeMode !== 'lastTrain' &&
                isJourneyCancelled(train) &&
                getEffectiveDepartureMinutes(train) >= targetTimeMinutes - 15)
    );

    let displayTrains: TrainInfo[] = [];

    if (nextCatchableTrainIndex === -1) {
        displayTrains = orderedTrains.slice(-3);
    } else {
        displayTrains = orderedTrains.slice(
            nextCatchableTrainIndex,
            nextCatchableTrainIndex + 3
        );
    }

    return result(
        displayTrains,
        nextCatchableTrainIndex === -1
            ? orderedTrains
            : orderedTrains.slice(nextCatchableTrainIndex),
        nextCatchableTrainIndex === -1
    );
}

interface TrainListProps extends TransferFilterProps {
    stations: Station[];
    widgetMessageTemplate?: string;
    widgetAppearance?: AppearanceMode;
    widgetOrigin?: string;
    widgetDestination?: string;
    originId: string;
    destId: string;
    date: string;
    time: string;
    timeMode: TimeMode;
    electronicTicketOnly: boolean;
    onSelect: (train: TrainInfo | null) => void;
    selectedTrainNo: string | null;
    refreshLiveNonce?: number;
    onRefreshingLiveChange?: (isRefreshing: boolean) => void;
    showHeading?: boolean;
}

export function TrainList({
    stations,
    transferMinutes,
    onIncludeTransfers,
    widgetMessageTemplate = '',
    widgetAppearance = 'light',
    widgetOrigin = '',
    widgetDestination = '',
    originId,
    destId,
    date,
    time,
    timeMode,
    electronicTicketOnly,
    onSelect,
    selectedTrainNo,
    refreshLiveNonce = 0,
    onRefreshingLiveChange,
    showHeading = true,
}: TrainListProps) {
    const { t, language } = useI18n();
    const include = transferMinutes > 0;
    const [fares, setFares] = useState<JourneyFares>({});
    const [board, setBoard] = useState<Board>({
        trains: [],
        groups: [],
        fetchedAt: 0,
    });
    const { trains: allTrains, groups, fetchedAt } = board;
    const deadline = nextExpiry(board);
    useEffect(() => {
        if (deadline == null) return;
        const expire = () =>
            setBoard((current) => expireBoard(current, Date.now()));
        const timer = window.setTimeout(
            expire,
            Math.max(0, deadline - Date.now()) + 1
        );
        document.addEventListener('visibilitychange', expire);
        return () => {
            window.clearTimeout(timer);
            document.removeEventListener('visibilitychange', expire);
        };
    }, [deadline]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [warmingRetryNonce, setWarmingRetryNonce] = useState(0);
    const lastFetchTimeRef = useRef<number | null>(null);
    const lastFetchParamsRef = useRef<string>('');
    const requestIdRef = useRef(0);
    const selectionRef = useRef({ onSelect, selectedTrainNo });
    useEffect(() => {
        selectionRef.current = { onSelect, selectedTrainNo };
    }, [onSelect, selectedTrainNo]);
    const lastRefreshLiveNonceRef = useRef(refreshLiveNonce);
    const warmingRetryTimerRef = useRef<number | null>(null);

    const fetchSchedule = useCallback(
        (options: { refreshLive?: boolean } = {}) => {
            if (!originId || !destId) return;
            const isManualLiveRefresh = options.refreshLive === true;

            if (warmingRetryTimerRef.current) {
                window.clearTimeout(warmingRetryTimerRef.current);
                warmingRetryTimerRef.current = null;
            }

            // Prevent duplicate requests
            const currentParams = `${originId}-${destId}-${date}`;
            if (
                !isManualLiveRefresh &&
                lastFetchParamsRef.current === currentParams &&
                lastFetchTimeRef.current &&
                Date.now() - lastFetchTimeRef.current < 3000
            ) {
                console.log('Skipping duplicate request within 3 seconds');
                return;
            }

            const requestId = requestIdRef.current + 1;
            requestIdRef.current = requestId;
            lastFetchParamsRef.current = currentParams;
            // Keep existing results visible on refresh. Depending on the row
            // count here would cancel a pending partial-result warming retry.
            if (lastFetchTimeRef.current === null) setLoading(true);
            setError(null);
            if (isManualLiveRefresh) {
                onRefreshingLiveChange?.(true);
            }

            api.getSchedule(originId, destId, date, {
                refreshLive: isManualLiveRefresh,
                connections: include,
            })
                .then(async (res) => {
                    if (requestId !== requestIdRef.current) {
                        return;
                    }

                    const received = Date.now();
                    const expires = predictionDeadline(res.meta, received);
                    const links =
                        include && res.meta?.scheduleCacheStatus !== 'warming'
                            ? await loadConnections(res, stations)
                            : undefined;
                    if (requestId !== requestIdRef.current) return;

                    const published = res.journeyFares ?? {};
                    setFares({
                        ...published,
                        local:
                            published.local ??
                            res.trains.find(
                                (t) =>
                                    t.trainType.includes('區間') &&
                                    (t.price ?? 0) > 0
                            )?.price ??
                            undefined,
                    });
                    setBoard(
                        expireBoard(
                            {
                                trains: res.trains,
                                groups:
                                    links?.groups.map((g) => ({
                                        firstDeadline: expires,
                                        secondDeadline: expires,
                                        ...g,
                                    })) ?? [],
                                connectionsFailed: links?.failed,
                                fetchedAt: received,
                                deadline: expires,
                            },
                            Date.now()
                        )
                    );
                    lastFetchTimeRef.current = Date.now();

                    if (
                        res.meta?.scheduleCacheStatus === 'warming' ||
                        links?.warming
                    ) {
                        setLoading(!links);
                        warmingRetryTimerRef.current = window.setTimeout(() => {
                            warmingRetryTimerRef.current = null;
                            setWarmingRetryNonce((value) => value + 1);
                        }, SCHEDULE_WARMING_RETRY_MS);
                        return;
                    }

                    setLoading(false);
                })
                .catch((err) => {
                    if (requestId !== requestIdRef.current) {
                        return;
                    }

                    console.error(err);
                    lastFetchTimeRef.current = null;
                    setBoard({ trains: [], groups: [], fetchedAt: 0 });
                    setError(
                        getUserSafeErrorMessage(
                            err,
                            t,
                            'error.failedToLoadSchedule'
                        )
                    );
                    setLoading(false);
                })
                .finally(() => {
                    if (isManualLiveRefresh) {
                        onRefreshingLiveChange?.(false);
                    }
                });
        },
        [include, stations, originId, destId, date, onRefreshingLiveChange, t]
    );

    useEffect(() => {
        const initialFetchTimer = window.setTimeout(() => {
            fetchSchedule();
        }, 0);

        // Match the Worker live-board sync cadence.
        const interval = setInterval(() => {
            fetchSchedule();
        }, SCHEDULE_REFRESH_INTERVAL_MS);

        return () => {
            requestIdRef.current++;
            window.clearTimeout(initialFetchTimer);
            if (warmingRetryTimerRef.current) {
                window.clearTimeout(warmingRetryTimerRef.current);
                warmingRetryTimerRef.current = null;
            }
            clearInterval(interval);
        };
    }, [fetchSchedule, warmingRetryNonce]);

    useEffect(() => {
        if (lastRefreshLiveNonceRef.current === refreshLiveNonce) {
            return;
        }

        lastRefreshLiveNonceRef.current = refreshLiveNonce;
        const refreshTimer = window.setTimeout(() => {
            fetchSchedule({ refreshLive: true });
        }, 0);

        return () => window.clearTimeout(refreshTimer);
    }, [fetchSchedule, refreshLiveNonce]);

    const main = mainLine(originId, destId);
    const eligibleTrains = useMemo(
        () =>
            electronicTicketOnly
                ? allTrains.filter(supportsElectronicTicket).map((train) => ({
                      ...train,
                      price: cardPrice([train], fares, main),
                  }))
                : allTrains,
        [allTrains, electronicTicketOnly, fares, main]
    );
    const stationName = useCallback(
        (id: string) => {
            const s = stations.find((station) => station.id === id);
            return (language === 'en' ? s?.nameEn : s?.name) || s?.name || id;
        },
        [stations, language]
    );
    const { displayTrains, recommendedTrain } = useMemo(() => {
        if (!transferMinutes)
            return buildDisplayState(eligibleTrains, time, timeMode);
        const displayTrains = rankedTrains(
            eligibleTrains,
            groups,
            time,
            timeMode,
            electronicTicketOnly,
            transferMinutes,
            stationName
        );
        const rows = displayTrains.map((train) => {
            const change = train.transfer;
            if (!change) return train;
            if (electronicTicketOnly)
                return {
                    ...train,
                    price: cardPrice(
                        [change.first, change.second],
                        fares,
                        main
                    ),
                };
            if (
                change.first.trainType.includes('區間') &&
                change.second.trainType.includes('區間') &&
                fares.local != null &&
                main &&
                change.first.direction === change.second.direction
            )
                return { ...train, price: fares.local, through: true };
            return train;
        });
        return { displayTrains: rows, recommendedTrain: rows[0] ?? null };
    }, [
        eligibleTrains,
        groups,
        time,
        timeMode,
        electronicTicketOnly,
        transferMinutes,
        stationName,
        fares,
        main,
    ]);
    // A refresh should never expand a card the rider explicitly closed.
    const clearedFor = useRef<string | null>(null);
    const [collapsedTrain, setCollapsedTrain] = useState<string | null>(null);
    const focusToggle = useRef(false);
    function restoreToggleFocus(button: HTMLButtonElement | null) {
        if (button && focusToggle.current) {
            button.focus({ preventScroll: true });
            focusToggle.current = false;
        }
    }
    const searchKey = [
        timeMode,
        timeMode === 'now' ? '' : time,
        transferMinutes,
        electronicTicketOnly,
    ].join(':');
    useEffect(() => {
        function clearSelection(event: MouseEvent | TouchEvent) {
            if (
                !(event.target instanceof Element) ||
                event.target.closest(
                    '.train-card,.train-boarding-summary,button,a,label,input,select,textarea,summary,[contenteditable],[role="dialog"],[role="button"]'
                )
            )
                return;
            if (
                event.type === 'touchend' &&
                event.cancelable &&
                event.target.closest('.app-main')
            )
                event.preventDefault();
            clearedFor.current = searchKey;
            setCollapsedTrain(null);
            selectionRef.current.onSelect(null);
        }
        // WebKit omits clicks on blank space and may retarget them to a
        // nearby button. Handle stationary taps only, leaving scroll alone.
        let tap: Touch | undefined;
        function startTap(event: TouchEvent) {
            tap = event.touches.length === 1 ? event.touches[0] : undefined;
        }
        function endTap(event: TouchEvent) {
            const end = event.changedTouches[0];
            if (
                tap &&
                end &&
                tap.identifier === end.identifier &&
                Math.hypot(
                    tap.clientX - end.clientX,
                    tap.clientY - end.clientY
                ) < 8
            )
                clearSelection(event);
            tap = undefined;
        }
        document.addEventListener('click', clearSelection);
        document.addEventListener('touchstart', startTap, { passive: true });
        document.addEventListener('touchend', endTap, { passive: false });
        return () => {
            document.removeEventListener('click', clearSelection);
            document.removeEventListener('touchstart', startTap);
            document.removeEventListener('touchend', endTap);
        };
    }, [searchKey]);
    useEffect(() => {
        if (clearedFor.current === searchKey) return;
        clearedFor.current = null;
        const selected =
            displayTrains.find(
                (train) =>
                    train.trainNo === selectionRef.current.selectedTrainNo &&
                    canBoardTrain(train)
            ) ?? recommendedTrain;
        selectionRef.current.onSelect(
            selected ? { ...selected, predictionDeadline: deadline } : null
        );
    }, [displayTrains, recommendedTrain, searchKey, deadline]);

    useEffect(() => {
        if (!isAndroid() || loading || error) return;
        void NativeApp.saveWidget({
            snapshot: JSON.stringify({
                originId,
                destinationId: destId,
                origin: widgetOrigin,
                destination: widgetDestination,
                date,
                appearance: widgetAppearance,
                messageTemplate: widgetMessageTemplate,
                electronicTicketOnly,
                language,
                trains: allTrains.filter(canBoardTrain),
                fetchedAt,
                predictionDeadline: board.deadline ?? 0,
            }),
        }).catch(() => {});
    }, [
        originId,
        destId,
        widgetOrigin,
        widgetDestination,
        date,
        widgetAppearance,
        widgetMessageTemplate,
        electronicTicketOnly,
        language,
        allTrains,
        fetchedAt,
        board.deadline,
        loading,
        error,
    ]);

    if (!originId || !destId) return null;
    const notice = scheduleNotice(board, displayTrains.length === 0);

    return (
        <section
            aria-labelledby={showHeading ? 'train-list-heading' : undefined}
            aria-label={!showHeading ? t('app.selectTrain') : undefined}
        >
            {showHeading && (
                <TransferFilter
                    transferMinutes={transferMinutes}
                    onIncludeTransfers={onIncludeTransfers}
                />
            )}
            {!error && !loading && notice && (
                <div className='train-list-empty' role='status'>
                    {t(notice)}
                </div>
            )}
            {error ? (
                <div className='card-panel train-list-error'>
                    <div className='train-list-error-message'>{error}</div>
                </div>
            ) : loading ? (
                <TrainListSkeleton showLabel={false} />
            ) : displayTrains.length === 0 ? null : (
                <div className='train-list-container'>
                    {displayTrains.map((train) => {
                        const trainData = train as TrainInfo;
                        const change = train.transfer;
                        const en = language === 'en';
                        const cancelled = isJourneyCancelled(trainData);
                        const isSelected =
                            !cancelled && trainData.trainNo === selectedTrainNo;
                        const isDelayed =
                            !cancelled && (trainData.delay ?? 0) > 0;
                        const tripMin = getTripMinutes(
                            trainData.departureTime,
                            trainData.arrivalTime
                        );
                        const trainType = parseTrainType(
                            trainData.trainType,
                            language
                        );
                        const price =
                            formatPrice(trainData.price) ??
                            (electronicTicketOnly
                                ? en
                                    ? 'Unavailable'
                                    : '票價未提供'
                                : null);
                        const expanded = Boolean(
                            change &&
                            isSelected &&
                            collapsedTrain !== train.trainNo
                        );
                        const totalPrefix = expanded
                            ? en
                                ? 'Total '
                                : '共 '
                            : '';
                        const fare =
                            change &&
                            !electronicTicketOnly &&
                            !train.through ? (
                                <TransferFare
                                    totalPrefix={totalPrefix}
                                    change={change}
                                    origin={originId}
                                    destination={destId}
                                    date={date}
                                />
                            ) : trainData.price != null && price ? (
                                totalPrefix + price
                            ) : (
                                price
                            );
                        const tripLine =
                            trainData.tripLine === 1
                                ? t('train.mountainLine')
                                : trainData.tripLine === 2
                                  ? t('train.coastLine')
                                  : null;
                        const delayStatus = isDelayed
                            ? t('train.delayedBy', {
                                  minutes: trainData.delay ?? 0,
                              })
                            : trainData.status === 'unknown'
                              ? t('train.liveUnknown')
                              : t('train.onTime');
                        const trainLabel = [
                            isSelected ? t('train.selected') : '',
                            `${trainType} ${trainData.trainNo}`,
                            directionLabel(trainData, language, stationName),
                            t('train.departureAt', {
                                time: trainData.departureTime,
                            }),
                            t('train.arrivalAt', {
                                time: trainData.arrivalTime,
                            }),
                            cancelled
                                ? ''
                                : t('train.duration', {
                                      duration: formatDuration(tripMin),
                                  }),
                            price ? t('train.fare', { price }) : '',
                            tripLine ?? '',
                            cancelled ? t('train.cancelled') : delayStatus,
                        ]
                            .filter(Boolean)
                            .join(language === 'en' ? ', ' : '，');

                        if (change && expanded)
                            return (
                                <TransferTimeline
                                    key={train.trainNo}
                                    stationName={stationName}
                                    toggleRef={restoreToggleFocus}
                                    onCollapse={(event) => {
                                        selectionFeedback();
                                        focusToggle.current =
                                            event.detail === 0;
                                        setCollapsedTrain(train.trainNo);
                                    }}
                                    en={en}
                                    change={change}
                                    times={[
                                        train.departureTime,
                                        change.reach,
                                        change.leave,
                                        train.arrivalTime,
                                    ]}
                                    stations={[
                                        widgetOrigin,
                                        change.via,
                                        widgetDestination,
                                    ]}
                                    identifiers={[
                                        <TrainIdentifier
                                            key='first'
                                            train={change.first}
                                            language={language}
                                        />,
                                        <TrainIdentifier
                                            key='second'
                                            train={change.second}
                                            language={language}
                                        />,
                                    ]}
                                    fare={fare}
                                />
                            );
                        return (
                            <button
                                key={trainData.trainNo}
                                type='button'
                                className={`card-panel clickable-item train-card ${change ? 'transfer-card' : ''} ${isSelected ? 'selected' : ''} ${cancelled ? 'train-card-cancelled' : ''}`}
                                disabled={cancelled}
                                ref={
                                    isSelected ? restoreToggleFocus : undefined
                                }
                                onClick={(event) => {
                                    selectionFeedback();
                                    focusToggle.current =
                                        Boolean(change) && event.detail === 0;
                                    setCollapsedTrain(null);
                                    if (change && isSelected) return;
                                    clearedFor.current = null;
                                    onSelect({
                                        ...trainData,
                                        predictionDeadline: deadline,
                                    });
                                }}
                                aria-pressed={isSelected}
                                aria-expanded={change ? false : undefined}
                                aria-label={change ? undefined : trainLabel}
                            >
                                <div className='train-card-times'>
                                    <span
                                        className={`train-card-time-cell ${isDelayed ? 'delayed' : ''}`}
                                    >
                                        <span className='train-card-time-value'>
                                            {isDelayed && (
                                                <span className='train-card-delayed-time'>
                                                    {addMinutes(
                                                        trainData.departureTime,
                                                        trainData.delay!
                                                    )}
                                                </span>
                                            )}
                                            <span
                                                className={
                                                    isDelayed
                                                        ? 'train-card-original-time'
                                                        : 'train-card-departure-time'
                                                }
                                            >
                                                {trainData.departureTime}
                                            </span>
                                        </span>
                                    </span>
                                    <div className='train-card-separator'>
                                        {!cancelled && (
                                            <span className='train-card-line' />
                                        )}
                                        <span
                                            className={`train-card-trip-time ${cancelled ? 'train-card-service' : ''}`}
                                        >
                                            {cancelled
                                                ? t('train.cancelled')
                                                : formatDuration(tripMin)}
                                        </span>
                                        {!cancelled && (
                                            <span className='train-card-line' />
                                        )}
                                    </div>
                                    <span
                                        className={`train-card-time-cell ${isDelayed ? 'delayed' : ''}`}
                                    >
                                        <span className='train-card-time-value'>
                                            {isDelayed && (
                                                <span className='train-card-delayed-time'>
                                                    {addMinutes(
                                                        trainData.arrivalTime,
                                                        trainData.delay!
                                                    )}
                                                </span>
                                            )}
                                            <span
                                                className={
                                                    isDelayed
                                                        ? 'train-card-original-time'
                                                        : 'train-card-arrival-time'
                                                }
                                            >
                                                {trainData.arrivalTime}
                                            </span>
                                        </span>
                                    </span>
                                </div>
                                <span className='train-card-price'>{fare}</span>
                                <div
                                    className='train-card-info'
                                    lang={en ? 'en' : 'zh-TW'}
                                >
                                    <TrainIdentifier
                                        train={change?.first ?? train}
                                        language={language}
                                        stationName={stationName}
                                    />
                                    {change && (
                                        <>
                                            <span className='train-card-next'>
                                                <ArrowRight
                                                    className='train-card-arrow'
                                                    size={13}
                                                    aria-hidden='true'
                                                />
                                                <TrainIdentifier
                                                    train={change.second}
                                                    language={language}
                                                    stationName={stationName}
                                                />
                                            </span>
                                            <span className='train-card-route'>
                                                {en
                                                    ? `Change at ${change.via}`
                                                    : `於${change.via}轉乘`}
                                            </span>
                                        </>
                                    )}
                                </div>
                                {!change && (
                                    <span className='train-card-route'>
                                        {tripLine}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>
            )}
        </section>
    );
}
