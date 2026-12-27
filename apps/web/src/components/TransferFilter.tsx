import { transferScenario } from '../api/client';
import { transferScenarios } from '../fixtures/storyFixtures';
import { useI18n } from '../i18n/useI18n';

import './TransferFilter.css';

export interface TransferFilterProps {
    transferMinutes: number;
    onIncludeTransfers: (enabled: boolean) => void;
}
export function TransferFilter({
    transferMinutes,
    onIncludeTransfers,
}: TransferFilterProps) {
    const { language, t } = useI18n();
    const en = language === 'en';
    const mock = transferScenario();
    return (
        <>
            {mock && (
                <nav
                    className='transfer-mocks'
                    aria-label={en ? 'Mock scenarios' : '模擬情境'}
                >
                    <small>MOCK</small>
                    {transferScenarios.map((key, i) => (
                        <a
                            key={key}
                            href={'?showcase=1&transfer=' + key}
                            aria-current={mock === key ? 'page' : undefined}
                        >
                            {
                                (en
                                    ? ['Transfer', 'Delay', 'Direct']
                                    : ['轉乘較快', '首班誤點', '直達較快'])[i]
                            }
                        </a>
                    ))}
                    <small className='mock-caption'>
                        {en ? 'Sample times and fares' : '模擬班次與票價'}
                        {mock === 'delay'
                            ? en
                                ? ' · Train 1100 delayed 4 min'
                                : ' · 1100 次誤點 4 分鐘'
                            : ''}
                    </small>
                </nav>
            )}
            <div className='transfer-filter'>
                <h2 id='train-list-heading' className='label-dim'>
                    {transferMinutes
                        ? en
                            ? 'Routes'
                            : '選擇行程'
                        : t('app.selectTrain')}
                </h2>
                <label>
                    {en ? 'Include transfers' : '包含轉乘'}
                    <input
                        type='checkbox'
                        role='switch'
                        checked={transferMinutes > 0}
                        onChange={(e) => onIncludeTransfers(e.target.checked)}
                    />
                </label>
            </div>
        </>
    );
}
