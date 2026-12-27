import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api, getUserSafeErrorMessage } from '../api/client';
import { loadConnections, type Connections } from '../api/connections';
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
import { rankedTrains } from '../transfers';
import type { JourneyFares, Station, TrainInfo } from '../types';
import { MockItinerary } from './MockItinerary';
import type { TimeMode } from './TimeSelector';
import { TrainListSkeleton } from './TrainListSkeleton';
import { TransferFare } from './TransferFare';
import {
    mockLayout,
    TransferFilter,
    type TransferFilterProps,
} from './TransferFilter';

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

function TrainIdentifier({
    train,
    language,
}: {
    train: TrainInfo;
    language: string;
}) {
    const emphasis = getTrainTypeEmphasis(train.trainType);
    return (
        <span className='train-card-identifier'>
            <span className={`train-card-type train-card-type-${emphasis}`}>
                {parseTrainType(train.trainType, language)}
            </span>{' '}
            {train.trainNo}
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
    const [connections, setConnections] = useState<Connections>({ groups: [] });
    const [allTrains, setAllTrains] = useState<TrainInfo[]>([]);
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
            setLoading(allTrains.length === 0);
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

                    const links =
                        include && res.meta?.scheduleCacheStatus !== 'warming'
                            ? await loadConnections(res, stations)
                            : undefined;
                    if (requestId !== requestIdRef.current) return;
                    if (include) setConnections(links ?? { groups: [] });
                    const published = res.journeyFares ?? {};
                    setFares({
                        ...published,
                        local:
                            published.local ??
                            res.trains.find(
                                (t) =>
                                    t.trainType.includes('區間') &&
                                    t.price != null
                            )?.price ??
                            undefined,
                    });
                    setAllTrains(res.trains);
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
        [
            include,
            stations,
            originId,
            destId,
            date,
            allTrains.length,
            onRefreshingLiveChange,
            t,
        ]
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
            connections.groups,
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
        connections,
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
    const searchKey = [
        timeMode,
        timeMode === 'now' ? '' : time,
        transferMinutes,
        electronicTicketOnly,
    ].join(':');
    useEffect(() => {
        function clearSelection(event: MouseEvent) {
            if (
                !(event.target instanceof Element) ||
                event.target.closest(
                    '.train-card,.train-boarding-summary,button,a,label,input,select,[role="dialog"],[role="button"]'
                )
            )
                return;
            clearedFor.current = searchKey;
            selectionRef.current.onSelect(null);
        }
        document.addEventListener('click', clearSelection);
        return () => document.removeEventListener('click', clearSelection);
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
        selectionRef.current.onSelect(selected);
    }, [displayTrains, recommendedTrain, searchKey]);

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
                fetchedAt: Date.now(),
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
        loading,
        error,
    ]);

    if (!originId || !destId) return null;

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
            {(electronicTicketOnly || include) && !loading && !error && (
                <small className='transfer-note'>
                    {electronicTicketOnly
                        ? language === 'en'
                            ? 'Adult fare card'
                            : '電子票證普通卡'
                        : language === 'en'
                          ? 'Adult ticket'
                          : '成人票'}
                    {include && ' · '}
                    {include &&
                        (timeMode === 'arrival' || timeMode === 'lastTrain'
                            ? language === 'en'
                                ? 'Latest departure'
                                : '最晚出發優先'
                            : language === 'en'
                              ? 'Earliest arrival'
                              : '最早抵達優先')}
                    {connections.failed
                        ? language === 'en'
                            ? ' · Partial results'
                            : ' · 部分班次載入失敗'
                        : connections.warming
                          ? language === 'en'
                              ? ' · Checking transfers…'
                              : ' · 轉乘查詢中…'
                          : connections.limited
                            ? (language === 'en'
                                  ? ' · Only via '
                                  : ' · 僅查 ') +
                              connections.groups
                                  .map((g) => stationName(g.id))
                                  .join('、')
                            : ''}
                </small>
            )}
            {error ? (
                <div className='card-panel train-list-error'>
                    <div className='train-list-error-message'>{error}</div>
                </div>
            ) : loading ? (
                <TrainListSkeleton showLabel={false} />
            ) : displayTrains.length === 0 ? (
                <div className='train-list-empty'>
                    {t('train.noTrainsAvailable')}
                </div>
            ) : (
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
                        const fare =
                            change &&
                            !electronicTicketOnly &&
                            !train.through ? (
                                <TransferFare
                                    change={change}
                                    origin={originId}
                                    destination={destId}
                                    date={date}
                                />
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

                        const layout = change && isSelected && mockLayout();
                        if (layout && change)
                            return (
                                <MockItinerary
                                    key={train.trainNo}
                                    layout={layout}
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
                                    duration={formatDuration(tripMin)}
                                    fare={fare}
                                />
                            );
                        return (
                            <button
                                key={trainData.trainNo}
                                type='button'
                                className={`card-panel clickable-item train-card ${change ? 'transfer-card' : ''} ${isSelected ? 'selected' : ''} ${cancelled ? 'train-card-cancelled' : ''}`}
                                disabled={cancelled}
                                onClick={() => {
                                    selectionFeedback();
                                    clearedFor.current = null;
                                    onSelect(trainData);
                                }}
                                aria-pressed={isSelected}
                                aria-expanded={change ? isSelected : undefined}
                                aria-label={change ? undefined : trainLabel}
                            >
                                {change && isSelected ? (
                                    <div className='train-itinerary'>
                                        <div>
                                            <b>{train.departureTime}</b>
                                            <span>
                                                {widgetOrigin}{' '}
                                                {en ? 'board' : '上車'}
                                            </span>
                                            <TrainIdentifier
                                                train={change.first}
                                                language={language}
                                            />
                                        </div>
                                        <div>
                                            <b>{change.reach}</b>
                                            <span>
                                                {change.via}{' '}
                                                {en ? 'get off' : '下車'}
                                            </span>
                                        </div>
                                        <div className='itinerary-wait'>
                                            <span>
                                                {en
                                                    ? `Change trains · ${change.wait} min`
                                                    : `換車 ${change.wait} 分鐘`}
                                            </span>
                                        </div>
                                        <div>
                                            <b>{change.leave}</b>
                                            <span>
                                                {change.via}{' '}
                                                {en ? 'board' : '上車'}
                                            </span>
                                            <TrainIdentifier
                                                train={change.second}
                                                language={language}
                                            />
                                        </div>
                                        <div>
                                            <b>{train.arrivalTime}</b>
                                            <span>
                                                {widgetDestination}{' '}
                                                {en ? 'arrive' : '抵達'}
                                            </span>
                                            <small>
                                                {formatDuration(tripMin)} ·{' '}
                                                {fare}
                                            </small>
                                        </div>
                                    </div>
                                ) : (
                                    <>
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
                                                        {
                                                            trainData.departureTime
                                                        }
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
                                                        : formatDuration(
                                                              tripMin
                                                          )}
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
                                        <span className='train-card-price'>
                                            {fare}
                                        </span>
                                        <div className='train-card-info'>
                                            <TrainIdentifier
                                                train={change?.first ?? train}
                                                language={language}
                                            />
                                            {change && (
                                                <>
                                                    <span
                                                        className='train-card-arrow'
                                                        aria-hidden='true'
                                                    >
                                                        →
                                                    </span>
                                                    <TrainIdentifier
                                                        train={change.second}
                                                        language={language}
                                                    />
                                                </>
                                            )}
                                        </div>
                                        <span className='train-card-route'>
                                            {change
                                                ? en
                                                    ? change.via +
                                                      ' · ' +
                                                      change.wait +
                                                      'm'
                                                    : change.via +
                                                      ' · ' +
                                                      change.wait +
                                                      ' 分'
                                                : tripLine}
                                        </span>
                                    </>
                                )}
                            </button>
                        );
                    })}
                </div>
            )}
        </section>
    );
}
