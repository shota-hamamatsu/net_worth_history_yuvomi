// An in-memory imitation of only the parts of yuvomi's budget API that this module uses.
// Shared by the preview and the tests. All data is fictional.
import { monthOf, shiftDate, shiftMonth } from '../src/logic.ts';

export interface Row {
    id: number;
    title: string;
    date: string;
    amount: number;
    account_id: number | null;
    is_pending: number;
    owner: number;
    visibility: 'shared' | 'private';
}

interface AccountRow {
    id: number;
    name: string;
    starting_balance: number;
    currency?: string;
    archived?: number;
}

export class Ledger {
    rows: Row[] = [];
    accounts: AccountRow[] = [];
    mode: 'shared' | 'personal' = 'shared';
    requests: string[] = [];
    latency = 0;
    active = 0;
    maxActive = 0;
    /** Makes the next requests fail (one is taken from the front each time). */
    failures: { status: number; message: string }[] = [];
    /** Recurring transactions created when a month is first opened (mimics yuvomi's behavior). */
    recurring: { account_id: number; amount: number; day: string } | null = null;
    private generated = new Set<string>();
    private replies = new Map<string, unknown>();
    private nextId = 1;
    today: string;

    constructor(today: string) {
        this.today = today;
    }

    add(date: string, account_id: number | null, amount: number, extra: Partial<Row> = {}): Row {
        const row: Row = {
            id: this.nextId,
            title: 'Transaction',
            date,
            amount,
            account_id,
            is_pending: 0,
            owner: 1,
            visibility: 'shared',
            ...extra,
        };
        this.nextId += 1;
        this.rows.push(row);
        return row;
    }

    balance(id: number): number {
        const start = this.accounts.find((account) => account.id === id)?.starting_balance ?? 0;
        return this.rows
            .filter((row) => row.account_id === id && !row.is_pending && row.date <= this.today)
            .reduce((sum, row) => sum + row.amount, start);
    }

    private async call<T>(name: string, signal: AbortSignal | undefined, run: () => T): Promise<T> {
        this.requests.push(name);
        this.active += 1;
        this.maxActive = Math.max(this.maxActive, this.active);
        try {
            await new Promise((resolve) => setTimeout(resolve, this.latency));
            signal?.throwIfAborted();
            const failure = this.failures.shift();
            if (failure) {
                throw Object.assign(new Error(failure.message), { status: failure.status });
            }
            return run();
        } finally {
            this.active -= 1;
        }
    }

    readonly api = {
        get: (path: string, opts?: { signal?: AbortSignal }): Promise<unknown> =>
            this.call(`GET ${path}`, opts?.signal, () => this.read(path)),
        post: (
            path: string,
            body: unknown,
            opts?: { signal?: AbortSignal; headers?: Record<string, string> },
        ): Promise<unknown> =>
            this.call(`POST ${path}`, opts?.signal, () => {
                const key = opts?.headers?.['Idempotency-Key'] ?? '';
                if (key && this.replies.has(key)) return this.replies.get(key);
                const { title, date, amount, account_id } = body as Row;
                const reply = { data: this.add(date, account_id, amount, { title }) };
                if (key) this.replies.set(key, reply);
                return reply;
            }),
        put: (path: string, body: unknown, opts?: { signal?: AbortSignal }): Promise<unknown> =>
            this.call(`PUT ${path}`, opts?.signal, () => {
                const row = this.rows.find((item) => path === `/budget/${item.id}`);
                if (!row) throw Object.assign(new Error('Entry not found'), { status: 404 });
                return { data: Object.assign(row, body) };
            }),
        delete: (path: string, opts?: { signal?: AbortSignal }): Promise<unknown> =>
            this.call(`DELETE ${path}`, opts?.signal, () => {
                this.rows = this.rows.filter((item) => path !== `/budget/${item.id}`);
                return null;
            }),
    };

    private read(path: string): unknown {
        const url = new URL(path, 'http://mock');
        if (url.pathname === '/preferences') return { data: { budget_mode: this.mode } };
        if (url.pathname === '/budget/accounts') {
            return {
                data: {
                    accounts: this.accounts.map((account) => ({
                        ...account,
                        current_balance: this.balance(account.id),
                    })),
                },
            };
        }
        if (url.pathname === '/budget/categories') {
            return {
                data: [
                    { key: 'other_income', label: 'Other income', type: 'income', sort_order: 1 },
                    { key: 'salary', label: 'Salary', type: 'income', sort_order: 0 },
                    { key: 'housing', label: 'Housing', type: 'expense', sort_order: 0 },
                ],
            };
        }
        if (url.pathname !== '/budget') throw new Error(`Path not in the mock: ${path}`);
        const month = url.searchParams.get('month') ?? '';
        if (this.recurring && !this.generated.has(month)) {
            this.generated.add(month);
            const { account_id, amount, day } = this.recurring;
            this.add(`${month}-${day}`, account_id, amount, { title: 'Recurring' });
        }
        const mine = url.searchParams.get('scope') !== 'household';
        const visible = (row: Row): boolean =>
            this.mode === 'shared' || (mine ? row.owner === 1 : row.visibility === 'shared');
        return { data: this.rows.filter((row) => monthOf(row.date) === month && visible(row)) };
    }
}

/** A fictional household for the preview: salary, living costs, savings, and card payments over the given number of years. */
export function sampleLedger(today: string, years: number): Ledger {
    const ledger = new Ledger(today);
    ledger.accounts = [
        { id: 1, name: 'Everyday account', starting_balance: 600_000 },
        { id: 2, name: 'Savings account', starting_balance: 1_500_000 },
        { id: 3, name: 'Investment funds', starting_balance: 300_000 },
        { id: 4, name: 'Credit card', starting_balance: 0 },
    ];
    let seed = 7;
    const random = (): number => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
    };
    let month = shiftMonth(monthOf(today), -years * 12);
    while (month <= monthOf(today)) {
        const put = (day: number, account: number, amount: number): void => {
            const date = shiftDate(`${month}-01`, day - 1);
            if (date <= today) ledger.add(date, account, Math.round(amount));
        };
        put(25, 1, 380_000 + (month.endsWith('-06') || month.endsWith('-12') ? 420_000 : 0));
        put(1, 1, -110_000);
        put(27, 1, -100_000);
        put(27, 2, 60_000);
        put(27, 3, 40_000);
        put(28, 3, (random() - 0.42) * 90_000);
        for (let day = 2; day <= 26; day += 3) put(day, 4, -4_000 - random() * 12_000);
        put(10, 1, -85_000 - random() * 20_000);
        put(10, 4, 88_000);
        month = shiftMonth(month, 1);
    }
    return ledger;
}
