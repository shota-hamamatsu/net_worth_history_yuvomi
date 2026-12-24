// 日付・残高・目盛りの計算。画面にもAPIにも依存しない純粋関数だけを置く。

export interface Account {
    id: number;
    name: string;
    balance: number; // 今日時点の残高
    currency: string | null; // null は家計簿の基準通貨
}

/** GET /budget が返す取引のうち使う項目。 */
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

/** 1日・1口座ごとの増減の合計。 */
export type DayRow = [date: string, accountId: number, amount: number];

export interface MonthData {
    rows: DayRow[];
    hasUnlinked: boolean; // 口座が未設定の確定取引があるか
}

export interface Snapshot {
    accounts: Account[];
    months: Map<string, MonthData>;
    today: string;
}

/** ある日の終わりの残高。 */
export interface Point {
    date: string;
    balances: Map<number, number>;
    total: number;
}

export interface View {
    accounts: Account[];
    daily: boolean;
    points: Point[];
    previous: Point; // points[0] の1つ前（最初の増減と期間増減の基準）
    firstEntryMonth: string | null;
    firstLinkedMonth: string | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const pad = (value: number): string => String(value).padStart(2, '0');
/** 小数の足し引きで出る誤差を落とす。 */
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

/** current から過去へ count か月分（新しい順）。 */
export function recentMonths(current: string, count: number): string[] {
    return Array.from({ length: count }, (_, i) => shiftMonth(current, -i));
}

export function isValidDate(date: string): boolean {
    return DATE_RE.test(date) && shiftDate(date, 0) === date;
}

/** 取引を1日・1口座ごとの増減にまとめる。未確定の取引は残高に入らないので除く。 */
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

/** 今月から途切れずに読み込めている月数。 */
export function loadedMonths(months: Map<string, MonthData>, today: string): number {
    let count = 0;
    while (months.has(shiftMonth(monthOf(today), -count))) count += 1;
    return count;
}

/**
 * 今日の残高から取引をさかのぼって引き、各日の終わりの残高を求める。
 * dates は昇順。最も古い日付より後の月がすべて months にあること。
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

/** 表示期間（月数。1は今月を日ごと）のグラフと表に使うデータ。 */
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
        // 取引が1件も無い古い月は、横線が続くだけなので表示しない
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

/** グラフの線1本。id が null なら合計。 */
export function valueOf(point: Point, id: number | null): number {
    return id === null ? point.total : (point.balances.get(id) ?? 0);
}

/** 0を必ず含む、1・2・5×10^n 刻みの目盛り（昇順）。 */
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
 * 「1,250,000」「1.250.000」「１２５００００円」「-5000」などを整数にする。読めなければ null。
 * 円に小数は無いので、最後の区切りの後ろが3桁のときだけ桁区切りとみなす（「1,5」は読まない）。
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
