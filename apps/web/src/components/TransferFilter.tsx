import { transferScenario } from '../api/client';
import { transferScenarios } from '../fixtures/storyFixtures';
import { useI18n } from '../i18n/useI18n';

import './TransferFilter.css';

export function mockLayout() {
    if (!transferScenario()) return;
    const layout = new URLSearchParams(window.location.search).get('layout');
    return layout === 'bridge' || layout === 'steps' ? layout : 'rail';
}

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
                    {(['bridge', 'rail', 'steps'] as const).map((key, i) => (
                        <a
                            key={key}
                            href={`?showcase=1&transfer=${mock}&layout=${key}`}
                            aria-current={
                                mockLayout() === key ? 'page' : undefined
                            }
                        >
                            {
                                (en
                                    ? ['Bridge', 'Timeline', 'Steps']
                                    : ['轉乘卡', '時間軸', '分段'])[i]
                            }
                        </a>
                    ))}
                    <select
                        aria-label={en ? 'Scenario' : '模擬情境'}
                        value={mock}
                        onChange={(e) =>
                            (window.location.search = `?showcase=1&transfer=${e.target.value}&layout=${mockLayout()}`)
                        }
                    >
                        {transferScenarios.map((key, i) => (
                            <option value={key} key={key}>
                                {
                                    (en
                                        ? ['Fast', '+4 min', 'Direct']
                                        : ['轉乘快', '誤點4分', '直達快'])[i]
                                }
                            </option>
                        ))}
                    </select>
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
