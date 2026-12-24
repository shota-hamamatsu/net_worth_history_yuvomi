// The "Record balance" dialog. Goes through input → checking the difference → saving.
import type { Api } from '/api.js';
import {
    type Plan,
    type Request,
    MAX_MONTHS,
    applyPlan,
    preparePlan,
    samePlan,
    validateRequest,
} from './adjust.ts';
import { button, el } from './dom.ts';
import { dateLabel, errorText, language, plainNumber, signedYen, tr, yen } from './i18n.ts';
import type { Key } from './keys.ts';
import type { Loader } from './loader.ts';
import { type Account, monthOf, parseYen, shiftMonth, todayKey } from './logic.ts';

interface Options {
    api: Api;
    loader: Loader;
    accounts: Account[];
    host: HTMLElement;
    signal: AbortSignal;
    onSaved: (message: string) => void;
}

function newKey(): string {
    // randomUUID is only available over https, so build it with getRandomValues
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return `nwh-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

function field(text: string, control: HTMLElement): HTMLLabelElement {
    const label = el('label', undefined, text);
    label.append(control);
    return label;
}

function describe(plan: Plan, request: Request): string {
    const sentences: string[] = [];
    if (plan.action === 'none') return tr('plan.none');
    if (plan.action === 'delete') {
        return tr('plan.delete', { amount: signedYen(plan.previousAmount) });
    }
    if (plan.action === 'create') {
        sentences.push(
            tr(plan.amount < 0 ? 'plan.expense' : 'plan.income', {
                date: dateLabel(request.date),
                amount: yen(Math.abs(plan.amount)),
            }),
            tr('plan.stats'),
        );
    } else {
        const from = signedYen(plan.previousAmount);
        sentences.push(tr('plan.update', { from, to: signedYen(plan.amount) }));
    }
    if (plan.category) sentences.push(tr('plan.category', { category: plan.category.name }));
    return sentences.join('\n');
}

export function openAdjustDialog(options: Options): void {
    const { api, loader, accounts, host, signal, onSaved } = options;
    const controller = new AbortController();
    const active = AbortSignal.any([signal, controller.signal]);
    const today = todayKey();

    const dialog = el('dialog', 'nwh-dialog');
    const form = el('form');
    form.noValidate = true;
    const title = el('h2', undefined, tr('record'));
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
    amount.dir = 'ltr';
    amount.placeholder = plainNumber(1_250_000);
    const fields = el('fieldset', 'nwh-fields');
    fields.append(
        field(tr('dialog.account'), account),
        field(tr('date'), date),
        field(tr('dialog.balance'), amount),
    );

    const review = el('div', 'nwh-review');
    review.hidden = true;
    const message = el('p', 'nwh-dialog__message');
    message.setAttribute('role', 'status');
    const cancel = button(tr('dialog.cancel'), 'nwh-button');
    const submit = button(tr('dialog.review'), 'nwh-button nwh-button--primary');
    submit.type = 'submit';
    const actions = el('div', 'nwh-dialog__actions');
    actions.append(cancel, submit);
    form.append(title, el('p', 'nwh-note', tr('dialog.note')), fields, review, message, actions);
    dialog.append(form);

    let pending: { request: Request; plan: Plan; key: string } | null = null;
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
        cancel.textContent = tr('dialog.cancel');
        submit.textContent = tr('dialog.review');
        submit.hidden = false;
        setBusy(false);
    };
    const showReview = (request: Request, plan: Plan): void => {
        pending = { request, plan, key: newKey() };
        const list = el('dl');
        for (const [name, value] of [
            [tr('dialog.ledger'), yen(plan.ledger)],
            [tr('dialog.entered'), yen(request.target)],
            [tr('dialog.difference'), signedYen(plan.correction)],
        ] as const) {
            list.append(el('dt', undefined, name), el('dd', 'nwh-num', value));
        }
        review.replaceChildren(list, el('p', undefined, describe(plan, request)));
        review.hidden = false;
        cancel.textContent = tr('dialog.back');
        submit.textContent = tr('dialog.save');
        submit.hidden = plan.action === 'none';
        setBusy(false);
    };

    const readRequest = (): Request | Key => {
        const target = parseYen(amount.value);
        if (target === null) return 'error.balance';
        const request = {
            accountId: Number(account.value),
            date: date.value,
            target,
            today: todayKey(),
        };
        return validateRequest(request) ?? request;
    };

    const onSubmit = async (): Promise<void> => {
        const current = pending;
        const request = current ? { ...current.request, today: todayKey() } : readRequest();
        if (typeof request === 'string') {
            setMessage(tr(request), true);
            return;
        }
        setBusy(true);
        setMessage(tr('status.checking'));
        try {
            const plan = await preparePlan(api, loader, request, language(), active);
            active.throwIfAborted();
            if (pending !== current) return; // "Back" was pressed during the check
            if (!current) {
                showReview(request, plan);
                setMessage('');
                return;
            }
            // If a family member added a transaction during the check, do not save the outdated difference
            if (!samePlan(plan, current.plan)) {
                showReview(request, plan);
                setMessage(tr('dialog.changed'), true);
                return;
            }
            setMessage(tr('dialog.saving'));
            writing = true;
            await applyPlan(api, plan, request, current.key);
            writing = false;
            const name = accounts.find((item) => item.id === request.accountId)?.name ?? '';
            onSaved(
                tr('dialog.saved', {
                    account: name,
                    date: dateLabel(request.date),
                    amount: yen(request.target),
                }),
            );
            dialog.close();
        } catch (error) {
            if (active.aborted || pending !== current) return;
            writing = false;
            setBusy(false);
            setMessage(errorText(error), true);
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
