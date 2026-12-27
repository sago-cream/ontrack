import { useLayoutEffect, useRef, type ReactNode } from 'react';

import { intermediateStops, minutes } from '../transfers';
import type { TrainInfo } from '../types';

import './TransferTimeline.css';

export function TransferTimeline({
    en,
    change,
    times,
    stations,
    identifiers,
    duration,
    fare,
    stationName,
}: {
    en: boolean;
    change: NonNullable<TrainInfo['transfer']>;
    times: [string, string, string, string];
    stations: [string, string, string];
    identifiers: [ReactNode, ReactNode];
    duration: string;
    fare: ReactNode;
    stationName: (id: string) => string;
}) {
    const card = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
        const panel = card.current?.closest('.app-main');
        const share = panel?.querySelector('.train-boarding-section');
        if (panel && share && card.current) {
            const { top, bottom } = card.current.getBoundingClientRect();
            const available = share.getBoundingClientRect().top - 8;
            if (top < 8 || bottom > available)
                panel.scrollTop += Math.min(top - 8, bottom - available);
        }
    }, []);

    function leg(i: 0 | 1) {
        const train = i === 0 ? change.first : change.second;
        const stops = intermediateStops(train, change.viaId, i === 1);
        const start = times[i * 2],
            end = times[i * 2 + 1];
        const ride = (minutes(end) - minutes(start) + 1440) % 1440;
        const terminus = train.terminusId && stationName(train.terminusId);
        const alight =
            i === 0 ? (en ? 'Get off' : '下車') : en ? 'Arrive' : '抵達';
        const durationText = ride + (en ? ' min' : ' 分');
        return (
            <div className='timeline-leg'>
                <div className='timeline-event'>
                    <b>{start}</b>
                    <span>
                        {stations[i]} <small>{en ? 'Board' : '上車'}</small>
                    </span>
                </div>
                <div className='timeline-service'>
                    {identifiers[i]}
                    {terminus && terminus !== train.terminusId && (
                        <span>
                            {en ? 'to ' : '往'}
                            {terminus}
                        </span>
                    )}
                </div>
                {stops?.length ? (
                    <details>
                        <summary>
                            {durationText} · {stops.length}
                            {en
                                ? stops.length === 1
                                    ? ' intermediate stop'
                                    : ' intermediate stops'
                                : ' 個中途站'}
                        </summary>
                        <p>{stops.map(stationName).join(' → ')}</p>
                    </details>
                ) : (
                    <div className='timeline-ride'>
                        {durationText}
                        {stops && (en ? ' · Nonstop' : ' · 中途不停靠')}
                    </div>
                )}
                <div className='timeline-event'>
                    <b>{end}</b>
                    <span>
                        {stations[i + 1]} <small>{alight}</small>
                    </span>
                </div>
            </div>
        );
    }
    return (
        <article
            ref={card}
            className='train-card transfer-card selected timeline-trip'
            aria-label={en ? 'Selected transfer' : '已選轉乘行程'}
        >
            {leg(0)}
            <div className='timeline-wait'>
                <strong>
                    {change.via} {en ? 'change' : '換車'} · {change.wait}
                    {en ? ' min' : ' 分鐘'}
                </strong>
            </div>
            {leg(1)}
            <footer>
                <span>
                    {en ? 'Total ' : '全程 '}
                    {duration}
                </span>
                <b>{fare}</b>
            </footer>
        </article>
    );
}
