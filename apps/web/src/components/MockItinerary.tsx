import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import type { TrainInfo } from '../types';

import './MockItinerary.css';

// Fictional platform assignments and calling patterns for the two showcase routes.
const sample = {
    short: [
        ['新竹', 'Hsinchu', '3B', '2A', '萬華', 'Wanhua'],
        [
            '高雄',
            'Kaohsiung',
            '1B',
            '2A',
            '桃園 中壢 新竹 竹南 苗栗 豐原',
            'Taoyuan Zhongli Hsinchu Zhunan Miaoli Fengyuan',
        ],
    ],
    long: [
        [
            '苗栗',
            'Miaoli',
            '4A',
            '1',
            '萬華 板橋 樹林 桃園 中壢 楊梅 竹北',
            'Wanhua Banqiao Shulin Taoyuan Zhongli Yangmei Zhubei',
        ],
        [
            '屏東',
            'Pingtung',
            '2B',
            '1A',
            '竹南 苗栗 豐原',
            'Zhunan Miaoli Fengyuan',
        ],
    ],
};
export function MockItinerary({
    layout,
    en,
    change,
    times,
    stations,
    identifiers,
    duration,
    fare,
}: {
    layout: 'bridge' | 'rail' | 'steps';
    en: boolean;
    change: NonNullable<TrainInfo['transfer']>;
    times: string[];
    stations: string[];
    identifiers: ReactNode[];
    duration: string;
    fare: ReactNode;
}) {
    const [step, setStep] = useState(0);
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
    const legs = sample[change.first.trainNo === '1100' ? 'short' : 'long'];
    const wait = (
        <div className='mock-wait'>
            <strong>
                {stations[1]} {en ? 'change' : '換車'} · {change.wait}
                {en ? ' min' : ' 分鐘'}
            </strong>
            <span>
                {legs[0][3]} → {legs[1][2]} {en ? '' : '月台'}
            </span>
        </div>
    );
    function leg(i: number) {
        const data = legs[i];
        const stops = data[en ? 5 : 4].split(' ');
        const start = times[i * 2],
            end = times[i * 2 + 1];
        const minutes = (s: string) =>
            Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
        const ride = (minutes(end) - minutes(start) + 1440) % 1440;
        const service = (
            <div className='mock-service'>
                {identifiers[i]}
                <span>
                    {en ? 'to ' : '往'}
                    {data[en ? 1 : 0]}
                </span>
            </div>
        );
        function event(off: number) {
            return (
                <div className='mock-event'>
                    <b>{off ? end : start}</b>
                    <span>
                        {stations[i + off]}{' '}
                        <small>
                            {off
                                ? i
                                    ? en
                                        ? 'Arrive'
                                        : '抵達'
                                    : en
                                      ? 'Exit'
                                      : '下車'
                                : en
                                  ? 'Board'
                                  : '上車'}
                        </small>
                    </span>
                    <strong>
                        {en ? 'Plat. ' : ''}
                        {data[2 + off]}
                        {en ? '' : ' 月台'}
                    </strong>
                </div>
            );
        }
        const calls = (
            <details key={i}>
                <summary>
                    {ride}
                    {en ? ' min' : ' 分'} · {stops.length}
                    {en ? ' intermediate stops' : ' 個中途站'}
                </summary>
                <p>{stops.join(' → ')}</p>
            </details>
        );
        return (
            <div className='mock-leg'>
                {layout === 'bridge' ? (
                    <>
                        <div className='mock-leg-heading'>
                            {service}
                            {calls}
                        </div>
                        <div className='mock-pair'>
                            {event(0)}
                            <span>→</span>
                            {event(1)}
                        </div>
                    </>
                ) : (
                    <>
                        {event(0)}
                        {service}
                        {calls}
                        {event(1)}
                    </>
                )}
            </div>
        );
    }
    return (
        <article
            ref={card}
            className={
                'train-card transfer-card selected mock-trip mock-' + layout
            }
        >
            {layout === 'steps' ? (
                <>
                    <div className='mock-tabs'>
                        {identifiers.map((id, i) => (
                            <button
                                type='button'
                                key={i}
                                aria-pressed={step === i}
                                onClick={() => setStep(i)}
                            >
                                {id}{' '}
                                <small>
                                    {en ? 'to ' : '往'}
                                    {legs[i][en ? 1 : 0]}
                                </small>
                            </button>
                        ))}
                    </div>
                    {step === 1 && wait}
                    {leg(step)}
                    {step === 0 && wait}
                    <button
                        className='mock-next'
                        type='button'
                        onClick={() => setStep(1 - step)}
                    >
                        {step
                            ? `← ${times[0]} ${stations[0]} → ${times[1]} ${stations[1]}`
                            : `${times[2]} ${stations[1]} → ${times[3]} ${stations[2]} ›`}
                    </button>
                </>
            ) : (
                <>
                    {leg(0)}
                    {wait}
                    {leg(1)}
                </>
            )}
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
