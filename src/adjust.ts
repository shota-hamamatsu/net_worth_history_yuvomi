// 「ある日の残高」を入力し、帳簿との差額を通常の取引として登録する処理。
import { type Loader, getWithRetry } from './loader.ts';
import {
    type Account,
    type Entry,
    isValidDate,
    monthOf,
    recentMonths,
    shiftMonth,
} from './logic.ts';

/** この名前の取引を「前回の調整」とみなす。v1 で登録した分も更新できるよう変更しない。 */
export const ADJUSTMENT_TITLE = '資産推移モジュールによる残高調整';
export const MAX_MONTHS = 120;

export interface WriteApi {
    get(path: string, opts?: { signal?: AbortSignal }): Promise<unknown>;
    post(
        path: string,
        body: unknown,
        opts?: { signal?: AbortSignal; headers?: Record<string, string> },
    ): Promise<unknown>;
    put(path: string, body: unknown, opts?: { signal?: AbortSignal }): Promise<unknown>;
    delete(path: string, opts?: { signal?: AbortSignal }): Promise<unknown>;
}

export interface Request {
    accountId: number;
    date: string;
    target: number;
    today: string;
}

export interface Plan {
    ledger: number; // 調整前の、その日の終わりの残高
    correction: number; // 入力額 − ledger
    action: 'none' | 'create' | 'update' | 'delete';
    entryId: number | null;
    amount: number; // 登録・更新後の調整取引の金額
    previousAmount: number;
}

export interface Category {
    key: string;
    name: string;
}

export function validateRequest(request: Request): string | null {
    const { date, today } = request;
    if (!isValidDate(date)) return '日付を入力してください。';
    if (date > today) return '未来の日付は指定できません。';
    if (monthOf(date) < shiftMonth(monthOf(today), 1 - MAX_MONTHS)) {
        return '日付は過去10年以内で指定してください。';
    }
    return null;
}

/** entries には request.date の月から今月までの全取引が必要。 */
export function planAdjustment(account: Account, entries: Entry[], request: Request): Plan {
    const { date, target, today } = request;
    const own = entries.filter((entry) => entry.account_id === account.id && !entry.is_pending);
    const later = own
        .filter((entry) => entry.date > date && entry.date <= today)
        .reduce((sum, entry) => sum + entry.amount, 0);
    const ledger = Math.round((account.balance - later) * 100) / 100;
    const correction = Math.round(target - ledger);

    const existing = own.filter(
        (entry) =>
            entry.date === date &&
            entry.title === ADJUSTMENT_TITLE &&
            !entry.is_recurring &&
            entry.recurrence_parent_id === null &&
            entry.transfer_entry_id === null,
    );
    if (existing.length > 1) {
        throw new Error(
            '同じ口座・日付の残高調整が複数あります。二重計上を防ぐため中止しました。家計簿で重複を確認してください。',
        );
    }
    const old = existing[0];
    const previousAmount = old?.amount ?? 0;
    const amount = Math.round((previousAmount + correction) * 100) / 100;
    const base = { ledger, correction, previousAmount, amount, entryId: old?.id ?? null };
    if (correction === 0) return { ...base, action: 'none' };
    if (!old) return { ...base, action: 'create' };
    return { ...base, action: Math.abs(amount) < 0.005 ? 'delete' : 'update' };
}

export function samePlan(a: Plan, b: Plan): boolean {
    return a.action === b.action && a.entryId === b.entryId && a.amount === b.amount;
}

export async function preparePlan(
    loader: Loader,
    request: Request,
    signal: AbortSignal,
): Promise<Plan> {
    const months: string[] = [];
    for (const month of recentMonths(monthOf(request.today), MAX_MONTHS)) {
        if (month < monthOf(request.date)) break;
        months.push(month);
    }
    const { accounts, entries } = await loader.fetchFresh(months, signal);
    const account = accounts.find((item) => item.id === request.accountId);
    if (!account) throw new Error('選択した口座が見つかりません。');
    return planAdjustment(account, entries, request);
}

/** 収入・支出それぞれの先頭のカテゴリ（yuvomi の既定と同じ選び方）。 */
export async function defaultCategory(
    api: WriteApi,
    amount: number,
    signal: AbortSignal,
): Promise<Category> {
    const type = amount < 0 ? 'expense' : 'income';
    const response = (await getWithRetry(api, '/budget/categories', signal)) as {
        data?: {
            key?: unknown;
            name?: unknown;
            label?: unknown;
            type?: unknown;
            sort_order?: unknown;
        }[];
    } | null;
    const [first] = (response?.data ?? [])
        .filter((item) => item.type === type && typeof item.key === 'string')
        .sort((a, b) => Number(a.sort_order) - Number(b.sort_order));
    if (!first) {
        throw new Error(`${type === 'income' ? '収入' : '支出'}カテゴリがありません。`);
    }
    return { key: String(first.key), name: String(first.label || first.name || first.key) };
}

/** 登録・更新する取引のカテゴリを選び直す必要があるか。符号が同じ更新なら元のまま残す。 */
export function needsCategory(plan: Plan): boolean {
    if (plan.action === 'create') return true;
    return plan.action === 'update' && plan.amount < 0 !== plan.previousAmount < 0;
}

export async function applyPlan(
    api: WriteApi,
    plan: Plan,
    request: Request,
    category: Category | null,
    idempotencyKey: string,
): Promise<void> {
    // 書き込みは画面を離れても中断しない（登録されたか分からなくなるため signal を渡さない）
    if (plan.action === 'delete') {
        await api.delete(`/budget/${plan.entryId}`);
    } else if (plan.action === 'update') {
        await api.put(`/budget/${plan.entryId}`, {
            amount: plan.amount,
            ...(category ? { category: category.key, subcategory: '' } : {}),
        });
    } else if (plan.action === 'create') {
        await api.post(
            '/budget',
            {
                title: ADJUSTMENT_TITLE,
                amount: plan.amount,
                category: category?.key,
                subcategory: '',
                date: request.date,
                account_id: request.accountId,
                is_recurring: false,
                visibility: 'shared',
            },
            { headers: { 'Idempotency-Key': idempotencyKey } },
        );
    }
}
