import { api } from '/api.js';
import { type Series, drawChart } from './chart.ts';
import { openAdjustDialog } from './dialog.ts';
import { button, el, trend } from './dom.ts';
import { dateLabel, errorText, monthLabel, period, signedYen, tr, yen } from './i18n.ts';
import { createLoader } from './loader.ts';
import { type Snapshot, type View, buildView, valueOf } from './logic.ts';

interface Context {
    signal?: AbortSignal;
    user?: { id?: number | string } | null;
}

const RANGES = [1, 6, 12, 24, 36, 60, 120]; // in months; 1 is this month by day
const RANGE_KEY = 'yuvomi-net-worth-history.range.v1';
const SERIES_KEY = 'yuvomi-net-worth-history.visible-series.v2'; // carries over the selection from v1.0.17
const COLORS = 7; // nwh-c-1 to 7 in style.css; gray from the 8th account on

interface Visible {
    total: boolean;
    accounts: Record<string, boolean>;
}

function storage(): Storage | null {
    try {
        return window.localStorage;
    } catch {
        return null; // blocked by the browser settings
    }
}

function write(key: string, value: string): void {
    try {
        storage()?.setItem(key, value);
    } catch {
        // Failing to save does not affect what this page shows
    }
}

function readVisible(): Visible {
    try {
        const saved = JSON.parse(storage()?.getItem(SERIES_KEY) ?? '{}') as Partial<Visible>;
        return { total: saved.total !== false, accounts: { ...saved.accounts } };
    } catch {
        return { total: true, accounts: {} };
    }
}

function readRange(): number {
    const saved = Number(storage()?.getItem(RANGE_KEY));
    return RANGES.includes(saved) ? saved : 12;
}

const colorOf = (index: number): string => (index < COLORS ? `nwh-c-${index + 1}` : 'nwh-c-rest');

export function render(container: HTMLElement, context: Context = {}): void {
    const signal = context.signal ?? new AbortController().signal;
    let current = new AbortController();
    const start = (): void => mount(container, context, AbortSignal.any([signal, current.signal]));
    const restart = (): void => {
        current.abort();
        current = new AbortController();
        start();
    };
    window.addEventListener('locale-changed', restart, { signal });
    start();
}

function mount(container: HTMLElement, context: Context, signal: AbortSignal): void {
    const loader = createLoader(api, String(context.user?.id ?? ''), storage());
    const visible = readVisible();
    let range = readRange();
    let snapshot: Snapshot | null = null;
    let view: View | null = null;
    let loading: AbortController | null = null;

    // --- Page skeleton ---
    const toolbar = el('div', 'page-toolbar');
    toolbar.append(el('h1', 'page-toolbar__title', tr('menu')));
    const body = el('div', 'app-page__body');
    const root = el('section', 'page-section nwh');
    body.append(root);

    const hero = el('div', 'nwh-hero');
    const heroText = el('div');
    const total = el('p', 'nwh-hero__value', '—');
    const change = el('p', 'nwh-hero__change');
    heroText.append(el('p', 'nwh-note', tr('now', { label: tr('total') })), total, change);
    const record = button(tr('record'), 'nwh-button nwh-button--primary');
    record.disabled = true;
    const reload = button(tr('reload'), 'nwh-button');
    const actions = el('div', 'nwh-actions');
    actions.append(record, reload);
    hero.append(heroText, actions);

    const ranges = el('div', 'nwh-ranges');
    ranges.setAttribute('role', 'group');
    ranges.setAttribute('aria-label', tr('range.label'));
    const rangeButtons = RANGES.map((months) => {
        const label = months === 1 ? tr('range.this_month') : period(months);
        const node = button(label, 'nwh-range');
        node.setAttribute('aria-pressed', String(months === range));
        node.addEventListener('click', () => {
            if (months === range) return;
            range = months;
            write(RANGE_KEY, String(range));
            rangeButtons.forEach((other) =>
                other.setAttribute('aria-pressed', String(other === node)),
            );
            redraw();
            void load();
        });
        return node;
    });
    ranges.append(...rangeButtons);

    const status = el('p', 'nwh-status');
    status.setAttribute('role', 'status');
    const notice = el('p', 'nwh-notice');
    notice.setAttribute('role', 'status');
    notice.hidden = true;
    const chart = el('div', 'nwh-chart');
    const cards = el('div', 'nwh-cards');
    cards.setAttribute('role', 'group');
    cards.setAttribute('aria-label', tr('chart.items'));
    const warning = el('p', 'nwh-notice nwh-notice--warning');
    warning.hidden = true;
    const details = el('details', 'nwh-details');
    const summary = el('summary', undefined, tr('table.show'));
    const tableHost = el('div', 'nwh-table-wrap');
    details.append(summary, tableHost);
    root.append(hero, notice, ranges, status, chart, cards, warning, details);
    container.replaceChildren(toolbar, body);

    // --- Rendering ---
    /** Items shown as lines and cards. The first is household net worth. */
    const allSeries = (): Series[] => [
        { id: null, name: tr('total'), className: 'nwh-c-total' },
        ...(view?.accounts ?? []).map(({ id, name }, i) => ({ id, name, className: colorOf(i) })),
    ];
    const isVisible = ({ id }: Series): boolean =>
        id === null ? visible.total : visible.accounts[id] !== false;

    const drawLines = (): void => {
        if (!view) return;
        const series = allSeries().filter(isVisible);
        if (series.length) drawChart(chart, view, series);
        else chart.replaceChildren(el('p', 'nwh-empty', tr('chart.empty')));
    };

    const drawCards = (): void => {
        const now = view?.points.at(-1);
        if (!now) return;
        const nodes = allSeries().map((item) => {
            const { id, name, className } = item;
            const node = button('', 'nwh-card');
            node.setAttribute('aria-pressed', String(isVisible(item)));
            const label = el('span', 'nwh-card__name');
            label.append(el('i', `nwh-key ${className}`), name);
            node.append(label, el('span', 'nwh-num', yen(valueOf(now, id))));
            node.addEventListener('click', () => {
                const next = !isVisible(item);
                if (id === null) visible.total = next;
                else visible.accounts[id] = next;
                node.setAttribute('aria-pressed', String(next));
                write(SERIES_KEY, JSON.stringify(visible));
                drawLines();
            });
            return node;
        });
        cards.replaceChildren(...nodes);
    };

    const drawTable = (): void => {
        if (!details.open || !view) return;
        const { accounts, points, previous, daily } = view;
        const table = el('table', 'nwh-table');
        const head = table.createTHead().insertRow();
        const titles = [
            tr(daily ? 'date' : 'month'),
            tr('total'),
            tr(daily ? 'delta.daily' : 'delta.monthly'),
        ];
        for (const text of [...titles, ...accounts.map((account) => account.name)]) {
            const cell = el('th', undefined, text);
            cell.scope = 'col';
            head.append(cell);
        }
        const rows = table.createTBody();
        for (let i = points.length - 1; i >= 0; i -= 1) {
            const point = points[i];
            if (!point) continue;
            const delta = point.total - (points[i - 1] ?? previous).total;
            const label = daily ? dateLabel(point.date) : monthLabel(point.date);
            const row = rows.insertRow();
            const heading = el(
                'th',
                undefined,
                i === points.length - 1 ? tr('now', { label }) : label,
            );
            heading.scope = 'row';
            row.append(
                heading,
                el('td', undefined, yen(point.total)),
                el('td', trend(delta), signedYen(delta)),
                ...accounts.map(({ id }) => el('td', undefined, yen(point.balances.get(id) ?? 0))),
            );
        }
        tableHost.replaceChildren(table);
    };

    const drawWarning = ({ accounts, firstEntryMonth, firstLinkedMonth }: View): void => {
        const messages: string[] = [];
        if (firstEntryMonth && (!firstLinkedMonth || firstEntryMonth < firstLinkedMonth)) {
            messages.push(
                firstLinkedMonth
                    ? tr('warn.unlinked_before', { month: monthLabel(firstLinkedMonth) })
                    : tr('warn.unlinked'),
            );
        }
        if (accounts.some(({ currency }) => (currency ?? 'JPY') !== 'JPY')) {
            messages.push(tr('warn.currency'));
        }
        warning.textContent = messages.join('\n');
        warning.hidden = messages.length === 0;
    };

    const redraw = (): void => {
        view = snapshot && buildView(snapshot, range);
        if (!view) return;
        const now = view.points.at(-1)?.total ?? 0;
        const diff = now - view.previous.total;
        total.textContent = yen(now);
        change.replaceChildren(
            el('strong', trend(diff), signedYen(diff)),
            ` ${tr('since', { date: dateLabel(view.previous.date) })}`,
        );
        record.disabled = false;
        root.classList.add('nwh--ready');
        drawCards();
        drawLines();
        drawTable();
        drawWarning(view);
    };

    // --- Loading ---
    const load = async (force = false): Promise<void> => {
        loading?.abort();
        const controller = new AbortController();
        loading = controller;
        const active = AbortSignal.any([signal, controller.signal]);
        let frame = 0;
        status.classList.remove('nwh-error');
        status.textContent = tr(snapshot ? 'status.checking' : 'status.loading');
        try {
            const result = await loader.load({
                range,
                force,
                signal: active,
                onProgress(partial, done, count) {
                    if (active.aborted) return;
                    if (done < count)
                        status.textContent = tr('status.progress', { done, total: count });
                    snapshot = partial;
                    // Batch updates into one frame instead of redrawing each time a month arrives
                    frame ||= requestAnimationFrame(() => {
                        frame = 0;
                        if (!active.aborted) redraw();
                    });
                },
            });
            cancelAnimationFrame(frame);
            snapshot = result;
            status.textContent = '';
            if (result.accounts.length) {
                redraw();
            } else {
                snapshot = null;
                view = null;
                total.textContent = '—';
                change.replaceChildren();
                record.disabled = true;
                warning.hidden = true;
                root.classList.remove('nwh--ready');
                status.textContent = tr('status.no_accounts');
            }
        } catch (error) {
            if (active.aborted) return;
            const failed = tr('status.failed', { reason: errorText(error) });
            status.classList.add('nwh-error');
            status.textContent = snapshot ? `${failed} ${tr('status.cached')}` : failed;
        }
    };

    reload.addEventListener('click', () => {
        notice.hidden = true;
        void load(true);
    });
    record.addEventListener('click', () => {
        if (!view) return;
        notice.hidden = true;
        openAdjustDialog({
            api,
            loader,
            accounts: view.accounts,
            host: root,
            signal,
            onSaved(message) {
                notice.textContent = message;
                notice.hidden = false;
                void load();
            },
        });
    });
    details.addEventListener('toggle', drawTable);

    let width = 0;
    const observer = new ResizeObserver(() => {
        if (chart.clientWidth === width) return;
        width = chart.clientWidth;
        drawLines();
    });
    observer.observe(chart);
    signal.addEventListener('abort', () => observer.disconnect(), { once: true });

    // Show the previous content immediately, then replace it with the latest in the background
    snapshot = loader.cached();
    redraw();
    void load();
}
