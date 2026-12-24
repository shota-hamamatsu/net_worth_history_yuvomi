// 「ある日の残高」を入力し、帳簿との差額を通常の取引として登録する処理。
import type { Api } from '/api.js';
import { type Key, ModuleError } from './keys.ts';
import { type Loader, getWithRetry } from './loader.ts';
import {
    type Account,
    type Entry,
    cents,
    isValidDate,
    monthOf,
    recentMonths,
    shiftMonth,
} from './logic.ts';

/** この名前の取引を「前回の調整」とみなす。v1 で登録した分も更新できるよう変更しない。 */
export const ADJUSTMENT_TITLE = '資産推移モジュールによる残高調整';
export const MAX_MONTHS = 120;

export interface Request {
    accountId: number;
    date: string;
    target: number;
    today: string;
}

/** 登録前に利用者へ見せる内容。 */
export interface Plan {
    ledger: number; // 調整前の、その日の終わりの残高
    correction: number; // 入力額 − ledger
    action: 'none' | 'create' | 'update' | 'delete';
    entryId: number | null;
    amount: number; // 登録・更新後の調整取引の金額
    previousAmount: number;
    category: Category | null; // null なら変更しない
}

interface Category {
    key: string;
    name: string;
}

export function validateRequest(request: Request): Key | null {
    const { date, today } = request;
    if (!isValidDate(date)) return 'error.date';
    if (date > today) return 'error.future';
    if (monthOf(date) < shiftMonth(monthOf(today), 1 - MAX_MONTHS)) {
        return 'error.too_old';
    }
    return null;
}

/** entries には request.date の月から今月までの全取引が必要。 */
function planAdjustment(
    account: Account,
    entries: Entry[],
    request: Request,
): Omit<Plan, 'category'> {
    const { date, target, today } = request;
    const own = entries.filter((entry) => entry.account_id === account.id && !entry.is_pending);
    const later = own
        .filter((entry) => entry.date > date && entry.date <= today)
        .reduce((sum, entry) => sum + entry.amount, 0);
    const ledger = cents(account.balance - later);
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
        throw new ModuleError('error.duplicate');
    }
    const old = existing[0];
    const previousAmount = old?.amount ?? 0;
    const amount = cents(previousAmount + correction);
    const base = { ledger, correction, previousAmount, amount, entryId: old?.id ?? null };
    if (correction === 0) return { ...base, action: 'none' };
    if (!old) return { ...base, action: 'create' };
    return { ...base, action: amount === 0 ? 'delete' : 'update' };
}

export function samePlan(a: Plan, b: Plan): boolean {
    return (
        a.action === b.action &&
        a.entryId === b.entryId &&
        a.amount === b.amount &&
        a.category?.key === b.category?.key
    );
}

/** 収入・支出それぞれの先頭のカテゴリ（yuvomi の既定と同じ選び方）。 */
async function defaultCategory(
    api: Api,
    amount: number,
    lang: string,
    signal: AbortSignal,
): Promise<Category> {
    const type = amount < 0 ? 'expense' : 'income';
    const response = (await getWithRetry(
        api,
        `/budget/categories?lang=${encodeURIComponent(lang)}`,
        signal,
    )) as {
        data?: Record<string, unknown>[];
    } | null;
    const [first] = (response?.data ?? [])
        .filter((item) => item['type'] === type && typeof item['key'] === 'string')
        .sort((a, b) => Number(a['sort_order']) - Number(b['sort_order']));
    if (!first) throw new ModuleError('error.category');
    const key = String(first['key']);
    return { key, name: String(first['label'] || first['name'] || key) };
}

/** 最新の取引から登録内容を決める。書き込みはしない。 */
export async function preparePlan(
    api: Api,
    loader: Loader,
    request: Request,
    lang: string,
    signal: AbortSignal,
): Promise<Plan> {
    const months = recentMonths(monthOf(request.today), MAX_MONTHS).filter(
        (month) => month >= monthOf(request.date),
    );
    const { accounts, entries } = await loader.fetchFresh(months, signal);
    const account = accounts.find((item) => item.id === request.accountId);
    if (!account) throw new ModuleError('error.account');
    const plan = planAdjustment(account, entries, request);
    // 符号が同じ更新なら、利用者が直したカテゴリを残す
    const needsCategory =
        plan.action === 'create' ||
        (plan.action === 'update' && plan.amount < 0 !== plan.previousAmount < 0);
    const category = needsCategory ? await defaultCategory(api, plan.amount, lang, signal) : null;
    return { ...plan, category };
}

export async function applyPlan(
    api: Api,
    plan: Plan,
    request: Request,
    idempotencyKey: string,
): Promise<void> {
    const { category } = plan;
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
