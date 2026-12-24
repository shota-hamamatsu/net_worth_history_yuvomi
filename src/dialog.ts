// 「残高を記録」ダイアログ。入力 → 差額の確認 → 登録 の順に進む。
import {
    type Category,
    type Plan,
    type Request,
    type WriteApi,
    MAX_MONTHS,
    applyPlan,
    defaultCategory,
    needsCategory,
    preparePlan,
    samePlan,
    validateRequest,
} from './adjust.ts';
import { button, dateLabel, el, signedYen, yen } from './dom.ts';
import type { Loader } from './loader.ts';
import { type Account, monthOf, parseYen, shiftMonth, todayKey } from './logic.ts';

interface Options {
    api: WriteApi;
    loader: Loader;
    accounts: Account[];
    host: HTMLElement;
    signal: AbortSignal;
    onSaved: (message: string) => void;
}

function newKey(): string {
    // randomUUID は https でしか使えないため getRandomValues で作る
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return `nwh-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

function field(text: string, control: HTMLElement): HTMLLabelElement {
    const label = el('label', undefined, text);
    label.append(control);
    return label;
}

function describe(plan: Plan, request: Request, category: Category | null): string {
    const type = plan.amount < 0 ? '支出' : '収入';
    const into = category ? `（カテゴリ: ${category.name}）` : '';
    switch (plan.action) {
        case 'none':
            return '帳簿の残高と一致しています。登録するものはありません。';
        case 'create':
            return `${dateLabel(request.date)}の${type}${into}として${yen(Math.abs(plan.amount))}を登録します。収入・支出の統計にも含まれます。`;
        case 'update':
            return `この日の登録済みの調整を ${signedYen(plan.previousAmount)} から ${signedYen(plan.amount)} に変更します${into}。`;
        case 'delete':
            return `この日の登録済みの調整（${signedYen(plan.previousAmount)}）が不要になるため、削除します。`;
    }
}

export function openAdjustDialog(options: Options): void {
    const { api, loader, accounts, host, signal, onSaved } = options;
    const controller = new AbortController();
    const active = AbortSignal.any([signal, controller.signal]);
    const today = todayKey();

    const dialog = el('dialog', 'nwh-dialog');
    const form = el('form');
    form.noValidate = true;
    const title = el('h2', undefined, '残高を記録');
    title.id = 'nwh-dialog-title';
    dialog.setAttribute('aria-labelledby', title.id);

    const account = el('select');
    for (const item of accounts) {
        const option = el('option', undefined, item.name);
        option.value = String(item.id);
        account.append(option);
    }
    const date = el('input');
    date.type = 'date';
    date.value = today;
    date.max = today;
    date.min = `${shiftMonth(monthOf(today), 1 - MAX_MONTHS)}-01`;
    const amount = el('input');
    amount.type = 'text';
    amount.inputMode = 'numeric';
    amount.autocomplete = 'off';
    amount.placeholder = '例: 1,250,000';
    const fields = el('fieldset', 'nwh-fields');
    fields.append(field('口座', account), field('日付', date), field('その日の残高（円）', amount));

    const review = el('div', 'nwh-review');
    review.hidden = true;
    const message = el('p', 'nwh-dialog__message');
    message.setAttribute('role', 'status');
    const cancel = button('キャンセル', 'nwh-button');
    const submit = button('差額を確認', 'nwh-button nwh-button--primary');
    submit.type = 'submit';
    const actions = el('div', 'nwh-dialog__actions');
    actions.append(cancel, submit);
    form.append(
        title,
        el('p', 'nwh-note', '通帳などの残高を入れると、帳簿との差額を取引として登録します。'),
        fields,
        review,
        message,
        actions,
    );
    dialog.append(form);

    let pending: { request: Request; plan: Plan; category: Category | null; key: string } | null =
        null;
    let writing = false;

    const setMessage = (text: string, isError = false): void => {
        message.textContent = text;
        message.classList.toggle('nwh-error', isError);
    };
    const setBusy = (busy: boolean): void => {
        submit.disabled = busy;
        fields.disabled = busy || pending !== null;
    };
    const showInput = (): void => {
        pending = null;
        review.hidden = true;
        cancel.textContent = 'キャンセル';
        submit.textContent = '差額を確認';
        submit.hidden = false;
        setBusy(false);
    };
    const showReview = (request: Request, plan: Plan, category: Category | null): void => {
        pending = { request, plan, category, key: newKey() };
        const list = el('dl');
        for (const [name, value] of [
            ['帳簿の残高', yen(plan.ledger)],
            ['入力した残高', yen(request.target)],
            ['差額', signedYen(plan.correction)],
        ] as const) {
            list.append(el('dt', undefined, name), el('dd', 'nwh-num', value));
        }
        review.replaceChildren(list, el('p', undefined, describe(plan, request, category)));
        review.hidden = false;
        cancel.textContent = '戻る';
        submit.textContent = '登録する';
        submit.hidden = plan.action === 'none';
        setBusy(false);
    };

    const readRequest = (): Request | string => {
        const target = parseYen(amount.value);
        if (target === null) return '残高を整数で入力してください。';
        const request = {
            accountId: Number(account.value),
            date: date.value,
            target,
            today: todayKey(),
        };
        return validateRequest(request) ?? request;
    };
    const prepare = async (request: Request): Promise<[Plan, Category | null]> => {
        const plan = await preparePlan(loader, request, active);
        const category = needsCategory(plan)
            ? await defaultCategory(api, plan.amount, active)
            : null;
        return [plan, category];
    };

    const onSubmit = async (): Promise<void> => {
        const current = pending;
        const request = current?.request ?? readRequest();
        if (typeof request === 'string') {
            setMessage(request, true);
            return;
        }
        setBusy(true);
        setMessage('最新の取引を確認しています…');
        try {
            const [plan, category] = await prepare(request);
            active.throwIfAborted();
            if (!current) {
                showReview(request, plan, category);
                setMessage('');
                return;
            }
            // 確認中に家族が取引を追加していたら、古い差額のまま登録しない
            if (!samePlan(plan, current.plan)) {
                showReview(request, plan, category);
                setMessage('確認中に取引が変わったため、差額を計算し直しました。', true);
                return;
            }
            setMessage('登録しています…');
            writing = true;
            await applyPlan(api, plan, request, category, current.key);
            writing = false;
            const name = accounts.find((item) => item.id === request.accountId)?.name ?? '';
            onSaved(
                `${dateLabel(request.date)}の「${name}」を${yen(request.target)}に合わせました。`,
            );
            dialog.close();
        } catch (error) {
            writing = false;
            if (active.aborted) return;
            setBusy(false);
            setMessage(error instanceof Error ? error.message : '不明なエラーです。', true);
        }
    };

    form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (!submit.disabled) void onSubmit();
    });
    cancel.addEventListener('click', () => {
        if (writing) return;
        setMessage('');
        if (pending) showInput();
        else dialog.close();
    });
    dialog.addEventListener('cancel', (event) => {
        if (writing) event.preventDefault();
    });
    dialog.addEventListener('close', () => {
        controller.abort();
        dialog.remove();
    });
    signal.addEventListener('abort', () => dialog.close(), { signal: controller.signal });
    host.append(dialog);
    dialog.showModal();
    amount.focus();
}
