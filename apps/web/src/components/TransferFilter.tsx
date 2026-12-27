import { transferScenario } from '../api/client';
import { transferScenarios } from '../fixtures/storyFixtures';
import { useI18n } from '../i18n/useI18n';

import './TransferFilter.css';

export interface TransferFilterProps {
    transferMinutes: number;
    onTransferMinutes: (value: number) => void;
}
export function TransferFilter({
    transferMinutes,
    onTransferMinutes,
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
                                    : ['轉乘較快', '首班誤點', '直達較快'])[i]
                            }
                        </a>
                    ))}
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
                {transferMinutes > 0 && (
                    <select
                        aria-label={
                            en ? 'Minimum transfer time' : '最短換車時間'
                        }
                        value={transferMinutes}
                        onChange={(e) =>
                            onTransferMinutes(Number(e.target.value))
                        }
                    >
                        {[5, 10, 15, 20, 30, 45, 60].map((m) => (
                            <option key={m} value={m}>
                                {en ? '≥ ' + m + ' min' : '至少 ' + m + ' 分'}
                            </option>
                        ))}
                    </select>
                )}
                <label>
                    {en ? 'Include transfers' : '包含轉乘'}
                    <input
                        type='checkbox'
                        role='switch'
                        checked={transferMinutes > 0}
                        onChange={(e) =>
                            onTransferMinutes(e.target.checked ? 5 : 0)
                        }
                    />
                </label>
            </div>
        </>
    );
}
