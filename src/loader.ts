// Loading from yuvomi's budget API, and the in-browser cache.
import type { Api } from '/api.js';
import { ModuleError } from './keys.ts';
import {
    type Account,
    type Entry,
    type MonthData,
    type Snapshot,
    aggregate,
    balancesAt,
    loadedMonths,
    monthEnd,
    monthOf,
    recentMonths,
    shiftMonth,
    todayKey,
} from './logic.ts';

export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const CACHE_KEY = 'yuvomi-net-worth-history.cache.v2';
const OLD_CACHE_KEY = 'yuvomi-net-worth-history.month-cache.v1';
const CONCURRENCY = 6; // yuvomi's limit is 300 requests per minute
const RETRY_MS = [2000, 5000, 10000, 20000];
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const FRESH_MONTHS = 2; // this month and last month are always refetched

type CachedMonth = MonthData & { at: number };

interface Cache {
    user: string;
    personal: boolean;
    today: string;
    accounts: Account[];
    months: Record<string, CachedMonth>;
    anchor: Anchor;
}

/** Each account's balance at the end of a given day. It no longer matches if transactions in an older month change later. */
interface Anchor {
    date: string;
    balances: Record<string, number>;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null;
const flag = (value: unknown): boolean => value === true || Number(value) === 1;
const idOrNull = (value: unknown): number | null =>
    value === null || value === undefined || value === '' ? null : Number(value);

function dataOf(response: unknown): unknown {
    return isObject(response) ? response['data'] : undefined;
}

export function parseAccounts(response: unknown): Account[] {
    const data = dataOf(response);
    const list = isObject(data) ? data['accounts'] : undefined;
    if (!Array.isArray(list)) throw new ModuleError('error.response');
    return list.filter(isObject).flatMap((item) => {
        if (flag(item['archived'])) return [];
        const id = Number(item['id']);
        const balance = Number(item['current_balance']);
        if (!Number.isFinite(id) || !Number.isFinite(balance)) {
            throw new ModuleError('error.response');
        }
        const currency = typeof item['currency'] === 'string' ? item['currency'] : null;
        return [{ id, name: String(item['name'] || `#${id}`), balance, currency }];
    });
}

export function parseEntries(response: unknown): Entry[] {
    const list = dataOf(response);
    if (!Array.isArray(list)) throw new ModuleError('error.response');
    return list.filter(isObject).flatMap((item) => {
        const amount = Number(item['amount']);
        const date = item['date'];
        if (typeof date !== 'string' || !Number.isFinite(amount)) return [];
        return [
            {
                id: Number(item['id']),
                title: typeof item['title'] === 'string' ? item['title'] : null,
                date,
                amount,
                account_id: idOrNull(item['account_id']),
                is_pending: flag(item['is_pending']),
                is_recurring: flag(item['is_recurring']),
                recurrence_parent_id: idOrNull(item['recurrence_parent_id']),
                transfer_entry_id: idOrNull(item['transfer_entry_id']),
            },
        ];
    });
}

/** Retries after a delay, only on 429 (too many requests). */
export async function getWithRetry(api: Api, path: string, signal: AbortSignal): Promise<unknown> {
    for (let attempt = 0; ; attempt += 1) {
        signal.throwIfAborted();
        try {
            return await api.get(path, { signal });
        } catch (error) {
            const delay = RETRY_MS[attempt];
            if (!isObject(error) || error['status'] !== 429 || delay === undefined) throw error;
            const retryAfter = Number(error['retryAfter']) * 1000 || 0;
            const ms = Math.min(Math.max(delay, retryAfter), 60_000);
            await new Promise((resolve) => setTimeout(resolve, ms));
        }
    }
}

/** Processes at most CONCURRENCY items at a time. If any one fails, the rest are aborted. */
async function runPool<T>(
    items: T[],
    signal: AbortSignal,
    task: (item: T, signal: AbortSignal) => Promise<void>,
): Promise<void> {
    const controller = new AbortController();
    const active = AbortSignal.any([signal, controller.signal]);
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < items.length) {
            const item = items[next] as T;
            next += 1;
            await task(item, active);
        }
    };
    try {
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
    } catch (error) {
        controller.abort();
        throw error;
    }
}

function readCache(store: Store | null, user: string): Cache | null {
    try {
        store?.removeItem(OLD_CACHE_KEY); // v1 also stored transaction names, so delete it
        const cache = JSON.parse(store?.getItem(CACHE_KEY) ?? 'null') as Cache | null;
        // Do not show the balances of another person using the same browser
        if (!cache || cache.user !== user || !Array.isArray(cache.accounts)) return null;
        if (!isObject(cache.months) || !isObject(cache.anchor?.balances)) return null;
        return cache;
    } catch {
        return null;
    }
}

export interface LoadOptions {
    range: number;
    force?: boolean;
    signal: AbortSignal;
    /** Partial results. They arrive starting from the newest month. */
    onProgress?: (snapshot: Snapshot, done: number, total: number) => void;
}

export interface Loader {
    /** The previously stored content, for showing immediately without any requests. */
    cached(): Snapshot | null;
    load(options: LoadOptions): Promise<Snapshot>;
    /** Always refetches the transactions in months and the account balances from the server. */
    fetchFresh(
        months: string[],
        signal: AbortSignal,
    ): Promise<{ accounts: Account[]; entries: Entry[] }>;
}

export function createLoader(
    api: Api,
    user: string,
    store: Store | null,
    now: () => Date = () => new Date(),
): Loader {
    const initial = readCache(store, user);
    const months = new Map<string, CachedMonth>(Object.entries(initial?.months ?? {}));
    let anchor: Anchor | null = initial?.anchor ?? null;
    let personal = initial?.personal; // the mode when months was loaded

    /** What is passed to the UI. A copy, so that changes to months during loading do not mix into the displayed balances. */
    const snapshotOf = (accounts: Account[], today: string): Snapshot => ({
        accounts,
        months: new Map(months),
        today,
    });

    const fetchAccounts = async (signal: AbortSignal): Promise<Account[]> =>
        parseAccounts(await getWithRetry(api, '/budget/accounts', signal));

    /** Whether the budget is in personal mode. In shared mode every scope gives the same result, so one request is enough. */
    const fetchPersonal = async (signal: AbortSignal): Promise<boolean> => {
        try {
            const data = dataOf(await getWithRetry(api, '/preferences', signal));
            return !(isObject(data) && data['budget_mode'] === 'shared');
        } catch (error) {
            if (signal.aborted) throw error;
            return true; // if unknown, read both scopes (slower, but misses nothing)
        }
    };

    const fetchEntries = async (
        month: string,
        bothScopes: boolean,
        signal: AbortSignal,
    ): Promise<Entry[]> => {
        const scopes = bothScopes ? ['mine', 'household'] : ['household'];
        const lists = await Promise.all(
            scopes.map(async (scope) =>
                parseEntries(
                    await getWithRetry(api, `/budget?month=${month}&scope=${scope}`, signal),
                ),
            ),
        );
        return [...new Map(lists.flat().map((entry) => [entry.id, entry])).values()];
    };

    /** Whether the stored balances match those calculated backward from the current balances. */
    const anchorHolds = (accounts: Account[], today: string): boolean => {
        if (!anchor) return false;
        const { date, balances } = anchor;
        const oldestLoaded = shiftMonth(monthOf(today), 1 - loadedMonths(months, today));
        if (oldestLoaded > shiftMonth(monthOf(date), 1)) return false;
        if (Object.keys(balances).length !== accounts.length) return false;
        const [point] = balancesAt({ accounts, months, today }, [date]);
        return accounts.every(({ id }) => {
            const saved = balances[id];
            return saved !== undefined && Math.abs((point?.balances.get(id) ?? 0) - saved) < 0.005;
        });
    };

    const save = (accounts: Account[], personal: boolean, today: string): void => {
        const date = monthEnd(shiftMonth(monthOf(today), -FRESH_MONTHS));
        const [point] = balancesAt({ accounts, months, today }, [date]);
        anchor = { date, balances: Object.fromEntries(point?.balances ?? []) };
        const cache: Cache = {
            user,
            personal,
            today,
            accounts,
            months: Object.fromEntries(months),
            anchor,
        };
        try {
            store?.setItem(CACHE_KEY, JSON.stringify(cache));
        } catch {
            // Failing to save does not affect the display (the next load just will not be faster)
        }
    };

    return {
        cached: () => (initial ? snapshotOf(initial.accounts, initial.today) : null),

        async load({ range, force = false, signal, onProgress }) {
            const today = todayKey(now());
            const wanted = recentMonths(monthOf(today), Math.max(range, FRESH_MONTHS));
            const recent = wanted.slice(0, FRESH_MONTHS);
            const [firstAccounts, mode] = await Promise.all([
                fetchAccounts(signal),
                fetchPersonal(signal),
            ]);
            let accounts = firstAccounts;
            if (mode !== personal) months.clear();
            personal = mode;
            if (!accounts.length) return snapshotOf(accounts, today);

            const fetched = new Set<string>();
            const fetchMonths = async (list: string[]): Promise<void> => {
                const total = fetched.size + list.length;
                await runPool(list, signal, async (month, active) => {
                    const data = aggregate(await fetchEntries(month, mode, active));
                    active.throwIfAborted();
                    months.set(month, { ...data, at: now().getTime() });
                    fetched.add(month);
                    if (recent.every((item) => fetched.has(item))) {
                        onProgress?.(snapshotOf(accounts, today), fetched.size, total);
                    }
                });
            };
            const isStale = (month: string): boolean => {
                const cachedMonth = months.get(month);
                return !cachedMonth || now().getTime() - cachedMonth.at > MAX_AGE_MS;
            };

            await fetchMonths(
                wanted.filter((month) => force || recent.includes(month) || isStale(month)),
            );
            // Opening a month may cause yuvomi to create recurring transactions, so reread the balances after the transactions
            accounts = await fetchAccounts(signal);
            if (!anchorHolds(accounts, today)) {
                for (const month of [...months.keys()]) {
                    if (!wanted.includes(month)) months.delete(month);
                }
                const rest = wanted.filter((month) => !fetched.has(month));
                if (rest.length) {
                    await fetchMonths(rest);
                    accounts = await fetchAccounts(signal);
                }
            }
            signal.throwIfAborted();
            save(accounts, mode, today);
            return snapshotOf(accounts, today);
        },

        async fetchFresh(list, signal) {
            const mode = await fetchPersonal(signal); // the stored mode may be outdated
            const entries: Entry[] = [];
            await runPool(list, signal, async (month, active) => {
                entries.push(...(await fetchEntries(month, mode, active)));
            });
            return { accounts: await fetchAccounts(signal), entries };
        },
    };
}
