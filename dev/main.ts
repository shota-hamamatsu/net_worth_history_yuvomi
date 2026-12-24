import { render } from '../src/index.ts';
import { todayKey } from '../src/logic.ts';
import { Ledger, sampleLedger } from './ledger.ts';
import { useLedger } from './mock-api.ts';
import { LOCALES, setLocale } from './mock-i18n.ts';

const SCENARIOS: Record<string, (today: string) => Ledger> = {
    標準: (today) => sampleLedger(today, 4),
    '10年分・遅い回線': (today) => Object.assign(sampleLedger(today, 10), { latency: 400 }),
    口座が10個: (today) => {
        const ledger = sampleLedger(today, 2);
        for (let id = 5; id <= 10; id += 1) {
            ledger.accounts.push({ id, name: `口座${id}`, starting_balance: id * 120_000 });
        }
        return ledger;
    },
    口座未設定の取引: (today) => {
        const ledger = sampleLedger(today, 0);
        ledger.add(`${Number(today.slice(0, 4)) - 1}-12-31`, null, -3000);
        return ledger;
    },
    口座なし: (today) => new Ledger(today),
    通信エラー: (today) => {
        const ledger = sampleLedger(today, 1);
        ledger.failures = Array.from({ length: 50 }, () => ({ status: 500, message: 'HTTP 500' }));
        return ledger;
    },
};

const bar = document.getElementById('dev-bar') as HTMLElement;
const app = document.getElementById('app') as HTMLElement;
const params = new URLSearchParams(location.search);
let controller = new AbortController();

function show(name: string): void {
    controller.abort();
    controller = new AbortController();
    const ledger = (SCENARIOS[name] ?? SCENARIOS['標準'])?.(todayKey());
    if (!ledger) return;
    ledger.latency ||= 80;
    useLedger(ledger);
    Object.assign(window, { ledger });
    // Use the scenario name as the user ID so that caches do not mix
    render(app, { signal: controller.signal, user: { id: name } });
}

const scenario = document.createElement('select');
scenario.setAttribute('aria-label', 'シナリオ');
for (const name of Object.keys(SCENARIOS)) scenario.add(new Option(name));
scenario.value = params.get('scenario') ?? '標準';
scenario.addEventListener('change', () => {
    saveParams();
    show(scenario.value);
});
const theme = document.createElement('button');
theme.textContent = 'ライト / ダーク';
theme.addEventListener('click', () => {
    const root = document.documentElement;
    root.dataset['theme'] = root.dataset['theme'] === 'dark' ? 'light' : 'dark';
});
const lang = document.createElement('select');
lang.setAttribute('aria-label', 'Language');
for (const code of LOCALES) lang.add(new Option(code));
lang.value = LOCALES.find((code) => code === params.get('lang')) ?? 'ja';
lang.addEventListener('change', () => {
    saveParams();
    setLocale(lang.value);
});
function saveParams(): void {
    const next = new URLSearchParams({ scenario: scenario.value, lang: lang.value });
    history.replaceState(null, '', `?${next}`);
}
setLocale(lang.value);
bar.append(scenario, theme, lang);
show(scenario.value);
