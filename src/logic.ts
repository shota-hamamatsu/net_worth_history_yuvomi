// Date, balance, and tick calculations. Only pure functions that depend on neither the UI nor the API.

export interface Account {
    id: number;
    name: string;
    balance: number; // balance as of today
    currency: string | null; // null is the budget's base currency
}

/** The fields we use from the transactions returned by GET /budget. */
export interface Entry {
    id: number;
    title: string | null;
    date: string;
    amount: number;
    account_id: number | null;
    is_pending: boolean;
    is_recurring: boolean;
    recurrence_parent_id: number | null;
    transfer_entry_id: number | null;
}

/** Total change per day and account. */
export type DayRow = [date: string, accountId: number, amount: number];

export interface MonthData {
    rows: DayRow[];
    hasUnlinked: boolean; // whether there are confirmed transactions without an account
}

export interface Snapshot {
    accounts: Account[];
    months: Map<string, MonthData>;
    today: string;
}

/** Balances at the end of a given day. */
export interface Point {
    date: string;
    balances: Map<number, number>;
    total: number;
}

export interface View {
    accounts: Account[];
    daily: boolean;
    points: Point[];
    previous: Point; // the one before points[0] (the base for the first change and the change over the period)
    firstEntryMonth: string | null;
    firstLinkedMonth: string | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const pad = (value: number): string => String(value).padStart(2, '0');
/** Removes the error that comes from adding and subtracting decimals. */
export const cents = (value: number): number => Math.round(value * 100) / 100;

function dateKey(date: Date): string {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function todayKey(now = new Date()): string {
    return dateKey(now);
}

export const monthOf = (date: string): string => date.slice(0, 7);

function parts(key: string): [number, number, number] {
    const [year = 0, month = 1, day = 1] = key.split('-').map(Number);
    return [year, month, day];
}

export function shiftMonth(month: string, delta: number): string {
    const [year, m] = parts(month);
    return dateKey(new Date(year, m - 1 + delta, 1)).slice(0, 7);
}

export function shiftDate(date: string, delta: number): string {
    const [year, month, day] = parts(date);
    return dateKey(new Date(year, month - 1, day + delta));
}

export function monthEnd(month: string): string {
    const [year, m] = parts(month);
    return dateKey(new Date(year, m, 0));
}

/** count months going back from current (newest first). */
export function recentMonths(current: string, count: number): string[] {
    return Array.from({ length: count }, (_, i) => shiftMonth(current, -i));
}

export function isValidDate(date: string): boolean {
    return DATE_RE.test(date) && shiftDate(date, 0) === date;
}

/** Groups transactions into changes per day and account. Unconfirmed transactions are excluded because they do not count toward balances. */
export function aggregate(entries: Entry[]): MonthData {
    const sums = new Map<string, DayRow>();
    let hasUnlinked = false;
    for (const entry of entries) {
        if (entry.is_pending) continue;
        if (entry.account_id === null) {
            hasUnlinked = true;
            continue;
        }
        const key = `${entry.date}/${entry.account_id}`;
        const row = sums.get(key);
        if (row) row[2] = cents(row[2] + entry.amount);
        else sums.set(key, [entry.date, entry.account_id, entry.amount]);
    }
    return { rows: [...sums.values()], hasUnlinked };
}

/** The number of months loaded without a gap, counting back from this month. */
export function loadedMonths(months: Map<string, MonthData>, today: string): number {
    let count = 0;
    while (months.has(shiftMonth(monthOf(today), -count))) count += 1;
    return count;
}

/**
 * Subtracts transactions backward from today's balance to get the balance at the end of each day.
 * dates is in ascending order. months must contain every month after the oldest date.
 */
export function balancesAt(snapshot: Snapshot, dates: string[]): Point[] {
    const { accounts, months, today } = snapshot;
    const rows = [...months.values()]
        .flatMap((data) => data.rows)
        .filter((row) => row[0] <= today)
        .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0));

    const running = new Map(accounts.map((account) => [account.id, account.balance]));
    const points: Point[] = [];
    let next = 0;
    for (const date of [...dates].reverse()) {
        for (let row = rows[next]; row && row[0] > date; row = rows[next]) {
            const balance = running.get(row[1]);
            if (balance !== undefined) running.set(row[1], cents(balance - row[2]));
            next += 1;
        }
        const total = [...running.values()].reduce((sum, value) => sum + value, 0);
        points.push({ date, balances: new Map(running), total: cents(total) });
    }
    return points.reverse();
}

/** Data for the chart and table over the displayed period (in months; 1 is this month by day). */
export function buildView(snapshot: Snapshot, range: number): View | null {
    const { accounts, months, today } = snapshot;
    const current = monthOf(today);
    const count = Math.min(range, loadedMonths(months, today));
    if (count < 1) return null;

    let firstEntryMonth: string | null = null;
    let firstLinkedMonth: string | null = null;
    const ids = new Set(accounts.map((account) => account.id));
    for (const month of recentMonths(current, count)) {
        const data = months.get(month);
        const linked = data?.rows.some((row) => ids.has(row[1]) && row[0] <= today) ?? false;
        if (linked) firstLinkedMonth = month;
        if (linked || data?.hasUnlinked) firstEntryMonth = month;
    }

    const daily = range === 1;
    const dates: string[] = [];
    if (daily) {
        for (let date = `${current}-01`; date <= today; date = shiftDate(date, 1)) dates.push(date);
    } else {
        // Older months without any transactions would only be a flat line, so do not show them
        const start = shiftMonth(current, 1 - count);
        const first = firstEntryMonth && firstEntryMonth > start ? firstEntryMonth : start;
        for (let month = first; month < current; month = shiftMonth(month, 1)) {
            dates.push(monthEnd(month));
        }
        dates.push(today);
    }
    const before = shiftDate(`${monthOf(dates[0] as string)}-01`, -1);
    const [previous, ...points] = balancesAt(snapshot, [before, ...dates]);
    if (!previous) return null;
    return { accounts, daily, points, previous, firstEntryMonth, firstLinkedMonth };
}

/** One line in the chart. If id is null, it is the total. */
export function valueOf(point: Point, id: number | null): number {
    return id === null ? point.total : (point.balances.get(id) ?? 0);
}

/** Ticks in steps of 1, 2, or 5 × 10^n that always include 0 (ascending). */
export function niceTicks(values: number[], intervals: number): number[] {
    const max = Math.max(0, ...values);
    const min = Math.min(0, ...values);
    const raw = Math.max((max - min) / intervals, 1);
    const base = 10 ** Math.floor(Math.log10(raw));
    const step = ([1, 2, 5, 10].find((m) => m * base >= raw) ?? 10) * base;
    const first = Math.floor(min / step);
    const last = Math.max(Math.ceil(max / step), first + 1);
    return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}

/**
 * Turns input such as "1,250,000", "1.250.000", "１２５００００円", or "-5000" into an integer, or null if it cannot be read.
 * Yen has no decimals, so a separator counts as digit grouping only when 3 digits follow the last one ("1,5" is not read).
 */
export function parseYen(text: string): number | null {
    const normalized = text
        .normalize('NFKC')
        .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15))
        .replace(/[−‐ー]/g, '-')
        .replace(/[\s円¥\\\u200e\u200f\u061c]/g, '');
    const match = /^([+-]?)(\d{1,13}|\d{1,3}([.,'’٬])(?:\d{2,3}\3)*\d{3})$/.exec(normalized);
    if (!match) return null;
    const value = Number(match[2]?.replace(/\D/g, ''));
    if (value >= 1e13) return null;
    return match[1] === '-' && value ? -value : value;
}
