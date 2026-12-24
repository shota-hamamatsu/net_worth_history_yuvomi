// yuvomi の家計簿APIからの読み込みと、ブラウザ内キャッシュ。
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

export interface Api {
    get(path: string, opts?: { signal?: AbortSignal }): Promise<unknown>;
}

export interface Store {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

export const CACHE_KEY = 'yuvomi-net-worth-history.cache.v2';
const OLD_CACHE_KEY = 'yuvomi-net-worth-history.month-cache.v1';
const CONCURRENCY = 6; // yuvomi の上限は1分300リクエスト
const RETRY_MS = [2000, 5000, 10000, 20000];
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const FRESH_MONTHS = 2; // 今月と先月は毎回取り直す

type CachedMonth = MonthData & { at: number };

interface Cache {
    user: string;
    personal: boolean;
    today: string;
    accounts: Account[];
    months: Record<string, CachedMonth>;
    anchor: Anchor;
}

/** ある日の終わりの各口座残高。古い月の取引が後から変わると、ここがずれる。 */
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
    if (!Array.isArray(list)) throw new Error('口座情報を読み取れませんでした。');
    return list.filter(isObject).flatMap((item) => {
        if (flag(item['archived'])) return [];
        const id = Number(item['id']);
        const balance = Number(item['current_balance']);
        if (!Number.isFinite(id) || !Number.isFinite(balance)) {
            throw new Error('口座の現在残高を読み取れませんでした。');
        }
        const currency = typeof item['currency'] === 'string' ? item['currency'] : null;
        return [{ id, name: String(item['name'] || `口座 ${id}`), balance, currency }];
    });
}

export function parseEntries(response: unknown): Entry[] {
    const list = dataOf(response);
    if (!Array.isArray(list)) throw new Error('取引を読み取れませんでした。');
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

function wait(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        const stop = (): void => {
            clearTimeout(timer);
            reject(signal.reason as Error);
        };
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', stop);
            resolve();
        }, ms);
        if (signal.aborted) stop();
        else signal.addEventListener('abort', stop, { once: true });
    });
}

/** 429（アクセス過多）のときだけ、間隔を空けて再試行する。 */
export async function getWithRetry(api: Api, path: string, signal: AbortSignal): Promise<unknown> {
    for (let attempt = 0; ; attempt += 1) {
        signal.throwIfAborted();
        try {
            return await api.get(path, { signal });
        } catch (error) {
            const delay = RETRY_MS[attempt];
            const status = isObject(error) ? Number(error['status']) : 0;
            if (signal.aborted || status !== 429 || delay === undefined) throw error;
            const retryAfter = isObject(error) ? Number(error['retryAfter']) * 1000 : 0;
            await wait(Math.min(Math.max(delay, retryAfter || 0), 60_000), signal);
        }
    }
}

async function runPool<T>(items: T[], task: (item: T) => Promise<void>): Promise<void> {
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < items.length) {
            const item = items[next] as T;
            next += 1;
            await task(item);
        }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
}

function readCache(store: Store | null, user: string): Cache | null {
    try {
        store?.removeItem(OLD_CACHE_KEY); // v1 は取引名まで保存していたので消す
        const cache = JSON.parse(store?.getItem(CACHE_KEY) ?? 'null') as Cache | null;
        // 同じブラウザを使う別の人の残高は表示しない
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
    /** 途中経過。新しい月から順に届く。 */
    onProgress?: (snapshot: Snapshot, done: number, total: number) => void;
}

export interface Loader {
    /** 前回保存した内容。通信せずにすぐ表示するためのもの。 */
    cached(): Snapshot | null;
    load(options: LoadOptions): Promise<Snapshot>;
    /** months の取引と口座残高を必ずサーバーから取り直す。 */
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
    let personal: boolean | null = initial?.personal ?? null;

    const fetchAccounts = async (signal: AbortSignal): Promise<Account[]> =>
        parseAccounts(await getWithRetry(api, '/budget/accounts', signal));

    /** 個人別家計簿モードか。共有モードでは scope を変えても結果が同じなので1回で済む。 */
    const fetchPersonal = async (signal: AbortSignal): Promise<boolean> => {
        try {
            const data = dataOf(await getWithRetry(api, '/preferences', signal));
            return !(isObject(data) && data['budget_mode'] === 'shared');
        } catch (error) {
            if (signal.aborted) throw error;
            return true; // 分からなければ両方の scope を読む（遅いが取りこぼさない）
        }
    };

    const fetchEntries = async (month: string, signal: AbortSignal): Promise<Entry[]> => {
        const scopes = personal === false ? ['household'] : ['mine', 'household'];
        const lists = await Promise.all(
            scopes.map(async (scope) =>
                parseEntries(
                    await getWithRetry(api, `/budget?month=${month}&scope=${scope}`, signal),
                ),
            ),
        );
        return [...new Map(lists.flat().map((entry) => [entry.id, entry])).values()];
    };

    const updateMode = async (signal: AbortSignal): Promise<void> => {
        const next = await fetchPersonal(signal);
        if (personal !== null && personal !== next) months.clear();
        personal = next;
    };

    /** 保存しておいた残高と、今の残高から逆算した残高が一致するか。 */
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

    const save = (accounts: Account[], today: string): void => {
        const date = monthEnd(shiftMonth(monthOf(today), -FRESH_MONTHS));
        const [point] = balancesAt({ accounts, months, today }, [date]);
        anchor = { date, balances: Object.fromEntries(point?.balances ?? []) };
        const cache: Cache = {
            user,
            personal: personal !== false,
            today,
            accounts,
            months: Object.fromEntries(months),
            anchor,
        };
        try {
            store?.setItem(CACHE_KEY, JSON.stringify(cache));
        } catch {
            // 保存できなくても表示には影響しない（次回が速くならないだけ）
        }
    };

    return {
        cached: () =>
            initial ? { accounts: initial.accounts, months, today: initial.today } : null,

        async load({ range, force = false, signal, onProgress }) {
            const today = todayKey(now());
            const wanted = recentMonths(monthOf(today), Math.max(range, FRESH_MONTHS));
            const recent = wanted.slice(0, FRESH_MONTHS);
            let [accounts] = await Promise.all([fetchAccounts(signal), updateMode(signal)]);
            if (!accounts.length) return { accounts, months, today };

            const fetched = new Set<string>();
            const fetchMonths = async (list: string[]): Promise<void> => {
                const total = fetched.size + list.length;
                await runPool(list, async (month) => {
                    const data = aggregate(await fetchEntries(month, signal));
                    signal.throwIfAborted();
                    months.set(month, { ...data, at: now().getTime() });
                    fetched.add(month);
                    if (recent.every((item) => fetched.has(item))) {
                        onProgress?.({ accounts, months, today }, fetched.size, total);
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
            // 月を開くと yuvomi が定期取引を作ることがあるので、残高は取引の後に読み直す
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
            save(accounts, today);
            return { accounts, months, today };
        },

        async fetchFresh(list, signal) {
            if (personal === null) await updateMode(signal);
            const entries: Entry[] = [];
            await runPool(list, async (month) => {
                entries.push(...(await fetchEntries(month, signal)));
            });
            return { accounts: await fetchAccounts(signal), entries };
        },
    };
}
