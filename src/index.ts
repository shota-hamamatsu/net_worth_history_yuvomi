import { api } from '/api.js';
import { type Series, drawChart } from './chart.ts';
import { openAdjustDialog } from './dialog.ts';
import { button, dateLabel, el, monthLabel, signedYen, trend, yen } from './dom.ts';
import { createLoader } from './loader.ts';
import { type Account, type Snapshot, type View, buildView } from './logic.ts';

interface Context {
    signal?: AbortSignal;
    user?: { id?: number | string } | null;
}

const RANGES: readonly [months: number, label: string][] = [
    [1, '今月'],
    [6, '6か月'],
    [12, '1年'],
    [24, '2年'],
    [36, '3年'],
    [60, '5年'],
    [120, '10年'],
];
const RANGE_KEY = 'yuvomi-net-worth-history.range.v1';
const SERIES_KEY = 'yuvomi-net-worth-history.visible-series.v2'; // v1.0.17 の選択を引き継ぐ
const COLORS = 7; // style.css の nwh-c-1〜7。8口座目以降は灰色

interface Visible {
    total: boolean;
    accounts: Record<string, boolean>;
}

function storage(): Storage | null {
    try {
        return window.localStorage;
    } catch {
        return null; // ブラウザの設定で禁止されている
    }
}

function write(key: string, value: string): void {
    try {
        storage()?.setItem(key, value);
    } catch {
        // 保存できなくても、この画面の表示には影響しない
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
    return RANGES.some(([months]) => months === saved) ? saved : 12;
}

const colorOf = (index: number): string => (index < COLORS ? `nwh-c-${index + 1}` : 'nwh-c-rest');

export function render(container: HTMLElement, context: Context = {}): void {
    const signal = context.signal ?? new AbortController().signal;
    const loader = createLoader(api, String(context.user?.id ?? ''), storage());
    const visible = readVisible();
    let range = readRange();
    let snapshot: Snapshot | null = null;
    let view: View | null = null;
    let loading: AbortController | null = null;

    // --- 画面の骨組み ---
    const toolbar = el('div', 'page-toolbar');
    toolbar.append(el('h1', 'page-toolbar__title', '資産推移'));
    const body = el('div', 'app-page__body');
    const root = el('section', 'page-section nwh');
    body.append(root);

    const hero = el('div', 'nwh-hero');
    const heroText = el('div');
    const total = el('p', 'nwh-hero__value', '—');
    const change = el('p', 'nwh-hero__change');
    heroText.append(el('p', 'nwh-note', '世帯総資産（現在）'), total, change);
    const record = button('残高を記録', 'nwh-button nwh-button--primary');
    record.disabled = true;
    const reload = button('再読み込み', 'nwh-button');
    const actions = el('div', 'nwh-actions');
    actions.append(record, reload);
    hero.append(heroText, actions);

    const ranges = el('div', 'nwh-ranges');
    ranges.setAttribute('role', 'group');
    ranges.setAttribute('aria-label', '表示期間');
    const rangeButtons = RANGES.map(([months, label]) => {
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
    cards.setAttribute('aria-label', 'グラフに表示する項目');
    const warning = el('p', 'nwh-notice nwh-notice--warning');
    warning.hidden = true;
    const details = el('details', 'nwh-details');
    const summary = el('summary');
    const tableHost = el('div', 'nwh-table-wrap');
    details.append(summary, tableHost);
    root.append(hero, notice, ranges, status, chart, cards, warning, details);
    container.replaceChildren(toolbar, body);

    // --- 描画 ---
    const isVisible = (account: Account): boolean => visible.accounts[account.id] !== false;

    const drawLines = (): void => {
        if (!snapshot || !view) return;
        const series: Series[] = snapshot.accounts.flatMap((account, i) =>
            isVisible(account)
                ? [{ id: account.id, name: account.name, className: colorOf(i) }]
                : [],
        );
        if (visible.total)
            series.unshift({ id: null, name: '世帯総資産', className: 'nwh-c-total' });
        if (series.length) drawChart(chart, view, series);
        else chart.replaceChildren(el('p', 'nwh-empty', '下の項目を押すとグラフに表示されます。'));
    };

    const card = (
        name: string,
        balance: number,
        color: string,
        pressed: boolean,
        toggle: () => void,
    ): HTMLButtonElement => {
        const node = button('', 'nwh-card');
        node.setAttribute('aria-pressed', String(pressed));
        const label = el('span', 'nwh-card__name');
        label.append(el('i', `nwh-key ${color}`), name);
        node.append(label, el('span', 'nwh-num', yen(balance)));
        node.addEventListener('click', () => {
            toggle();
            node.setAttribute('aria-pressed', String(node.getAttribute('aria-pressed') !== 'true'));
            write(SERIES_KEY, JSON.stringify(visible));
            drawLines();
        });
        return node;
    };

    const drawCards = (accounts: Account[], sum: number): void => {
        cards.replaceChildren(
            card('世帯総資産', sum, 'nwh-c-total', visible.total, () => {
                visible.total = !visible.total;
            }),
            ...accounts.map((account, i) =>
                card(account.name, account.balance, colorOf(i), isVisible(account), () => {
                    visible.accounts[account.id] = !isVisible(account);
                }),
            ),
        );
    };

    const drawTable = (): void => {
        if (!details.open || !snapshot || !view) return;
        const { accounts, today } = snapshot;
        const { points, previous, daily } = view;
        const table = el('table', 'nwh-table');
        const head = table.createTHead().insertRow();
        const titles = [daily ? '日付' : '月', '世帯総資産', daily ? '前日比' : '前月比'];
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
            const heading = el('th', undefined, point.date === today ? `${label}（現在）` : label);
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

    const drawWarning = (accounts: Account[], current: View): void => {
        const messages: string[] = [];
        const { firstEntryMonth, firstLinkedMonth } = current;
        if (firstEntryMonth && (!firstLinkedMonth || firstEntryMonth < firstLinkedMonth)) {
            const until = firstLinkedMonth ? `${monthLabel(firstLinkedMonth)}より前` : 'この期間';
            messages.push(
                `${until}の取引には口座が設定されていないため、残高の増減に反映されていません。家計簿で取引の「口座」を設定すると反映されます。`,
            );
        }
        const currencies = new Set(accounts.map((account) => account.currency ?? 'JPY'));
        if ([...currencies].some((currency) => currency !== 'JPY')) {
            messages.push(
                '円以外の口座があります。為替換算はせず、数値をそのまま円として合計しています。',
            );
        }
        warning.textContent = messages.join('\n');
        warning.hidden = messages.length === 0;
    };

    const redraw = (): void => {
        view = snapshot && buildView(snapshot, range);
        if (!snapshot || !view) return;
        const { accounts } = snapshot;
        const now = view.points.at(-1)?.total ?? 0;
        const diff = now - view.previous.total;
        total.textContent = yen(now);
        change.replaceChildren(
            el('strong', trend(diff), signedYen(diff)),
            `（${dateLabel(view.previous.date)}から）`,
        );
        summary.textContent = view.daily ? '日ごとの金額を表で見る' : '月ごとの金額を表で見る';
        record.disabled = false;
        root.classList.add('nwh--ready');
        drawCards(accounts, now);
        drawLines();
        drawTable();
        drawWarning(accounts, view);
    };

    // --- 読み込み ---
    const load = async (force = false): Promise<void> => {
        loading?.abort();
        const controller = new AbortController();
        loading = controller;
        const active = AbortSignal.any([signal, controller.signal]);
        let frame = 0;
        status.classList.remove('nwh-error');
        status.textContent = snapshot ? '最新の内容を確認しています…' : '読み込んでいます…';
        try {
            const result = await loader.load({
                range,
                force,
                signal: active,
                onProgress(partial, done, count) {
                    if (active.aborted) return;
                    if (done < count)
                        status.textContent = `読み込んでいます… ${done} / ${count} か月`;
                    snapshot = partial;
                    // 1画面分の更新にまとめ、月が届くたびに描き直さない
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
                root.classList.remove('nwh--ready');
                status.textContent = '口座がありません。家計簿の「口座」で登録してください。';
            }
        } catch (error) {
            if (active.aborted) return;
            const reason = error instanceof Error ? error.message : '不明なエラー';
            status.classList.add('nwh-error');
            status.textContent = `読み込めませんでした: ${reason}${snapshot ? '（前回までの内容を表示しています）' : ''}`;
        }
    };

    reload.addEventListener('click', () => {
        notice.hidden = true;
        void load(true);
    });
    record.addEventListener('click', () => {
        if (!snapshot) return;
        notice.hidden = true;
        openAdjustDialog({
            api,
            loader,
            accounts: snapshot.accounts,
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

    // 前回の内容をすぐ出し、裏で最新に差し替える
    snapshot = loader.cached();
    redraw();
    void load();
}
