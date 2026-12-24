import { render } from '../src/index.ts';
import { todayKey } from '../src/logic.ts';
import { Ledger, sampleLedger } from './ledger.ts';
import { useLedger } from './mock-api.ts';
import { LOCALES, setLocale } from './mock-i18n.ts';

const SCENARIOS: Record<string, (today: string) => Ledger> = {
    Standard: (today) => sampleLedger(today, 4),
    '10 years, slow connection': (today) =>
        Object.assign(sampleLedger(today, 10), { latency: 400 }),
    '10 accounts': (today) => {
        const ledger = sampleLedger(today, 2);
        for (let id = 5; id <= 10; id += 1) {
            ledger.accounts.push({ id, name: `Account ${id}`, starting_balance: id * 120_000 });
        }
        return ledger;
    },
    'Transactions without an account': (today) => {
        const ledger = sampleLedger(today, 0);
        ledger.add(`${Number(today.slice(0, 4)) - 1}-12-31`, null, -3000);
        return ledger;
    },
    'No accounts': (today) => new Ledger(today),
    'Network error': (today) => {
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
    const ledger = (SCENARIOS[name] ?? SCENARIOS['Standard'])?.(todayKey());
    if (!ledger) return;
    ledger.latency ||= 80;
    useLedger(ledger);
    Object.assign(window, { ledger });
    // Use the scenario name as the user ID so that caches do not mix
    render(app, { signal: controller.signal, user: { id: name } });
}

const scenario = document.createElement('select');
scenario.setAttribute('aria-label', 'Scenario');
for (const name of Object.keys(SCENARIOS)) scenario.add(new Option(name));
scenario.value = params.get('scenario') ?? 'Standard';
scenario.addEventListener('change', () => {
    saveParams();
    show(scenario.value);
});
const theme = document.createElement('button');
theme.textContent = 'Light / Dark';
theme.addEventListener('click', () => {
    const root = document.documentElement;
    root.dataset['theme'] = root.dataset['theme'] === 'dark' ? 'light' : 'dark';
});
const lang = document.createElement('select');
lang.setAttribute('aria-label', 'Language');
for (const code of LOCALES) lang.add(new Option(code));
lang.value = LOCALES.find((code) => code === params.get('lang')) ?? 'en';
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
