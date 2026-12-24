import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    type Entry,
    type MonthData,
    type Snapshot,
    aggregate,
    balancesAt,
    buildView,
    isValidDate,
    loadedMonths,
    monthEnd,
    niceTicks,
    parseYen,
    recentMonths,
    shiftDate,
} from './logic.ts';

const entry = (date: string, amount: number, extra: Partial<Entry> = {}): Entry => ({
    id: 1,
    title: null,
    date,
    amount,
    account_id: 1,
    is_pending: false,
    is_recurring: false,
    recurrence_parent_id: null,
    transfer_entry_id: null,
    ...extra,
});
const month = (...entries: Entry[]): MonthData => aggregate(entries);
const account = (id: number, balance: number) => ({
    id,
    name: `口座${id}`,
    balance,
    currency: null,
});

test('dates: end of month, leap years, and crossing years', () => {
    assert.equal(monthEnd('2024-02'), '2024-02-29');
    assert.equal(monthEnd('2026-02'), '2026-02-28');
    assert.equal(shiftDate('2026-01-01', -1), '2025-12-31');
    assert.deepEqual(recentMonths('2026-02', 3), ['2026-02', '2026-01', '2025-12']);
    assert.equal(isValidDate('2026-02-29'), false);
    assert.equal(isValidDate(''), false);
});

test('totals: groups by day and account, excluding unconfirmed transactions and those without an account', () => {
    const data = month(
        entry('2026-03-01', 100),
        entry('2026-03-01', -30),
        entry('2026-03-01', 5, { account_id: 2 }),
        entry('2026-03-02', 999, { is_pending: true }),
        entry('2026-03-03', 999, { account_id: null }),
    );
    assert.deepEqual(data.rows, [
        ['2026-03-01', 1, 70],
        ['2026-03-01', 2, 5],
    ]);
    assert.equal(data.hasUnlinked, true);
});

const snapshot: Snapshot = {
    accounts: [account(1, 1000), account(2, -200)],
    today: '2026-03-15',
    months: new Map([
        [
            '2026-03',
            month(
                entry('2026-03-01', 100),
                entry('2026-03-15', 50),
                entry('2026-03-20', 777), // future transactions are not included in today's balance
                entry('2026-03-10', -200, { account_id: 2 }),
            ),
        ],
        ['2026-02', month(entry('2026-02-28', 300), entry('2026-02-01', 20, { account_id: 9 }))],
        ['2026-01', month()],
    ]),
};

test("balances: works backward through transactions from today's balance", () => {
    const totals = balancesAt(snapshot, [
        '2026-02-27',
        '2026-02-28',
        '2026-03-01',
        '2026-03-14',
        '2026-03-15',
    ]).map((point) => [point.balances.get(1), point.balances.get(2), point.total]);
    assert.deepEqual(totals, [
        [550, 0, 550],
        [850, 0, 850],
        [950, 0, 950],
        [950, -200, 750],
        [1000, -200, 800],
    ]);
});

test('monthly view: omits older months without transactions and still gives the change for the first month', () => {
    const view = buildView(snapshot, 12);
    assert.deepEqual(
        view?.points.map((point) => point.date),
        ['2026-02-28', '2026-03-15'],
    );
    assert.equal(view?.previous.date, '2026-01-31');
    assert.equal(view?.previous.total, 550);
});

test('this month view: from the 1st through today, based on the end of last month', () => {
    const view = buildView(snapshot, 1);
    assert.equal(view?.points.length, 15);
    assert.equal(view?.previous.date, '2026-02-28');
    assert.equal(view?.points.at(-1)?.total, 800);
});

test('uses only the contiguous months when loading is incomplete', () => {
    const months = new Map(snapshot.months);
    months.delete('2026-02');
    assert.equal(loadedMonths(months, snapshot.today), 1);
    assert.equal(buildView({ ...snapshot, months }, 12)?.points.length, 1);
    assert.equal(buildView({ ...snapshot, months: new Map() }, 12), null);
});

test('detects earlier transactions without an account', () => {
    const months = new Map(snapshot.months);
    months.set('2026-01', month(entry('2026-01-05', 1, { account_id: null })));
    const view = buildView({ ...snapshot, months }, 12);
    assert.equal(view?.firstEntryMonth, '2026-01');
    assert.equal(view?.firstLinkedMonth, '2026-02');
});

test('ticks: include 0 and cover negative values', () => {
    assert.deepEqual(niceTicks([4_200_000], 5), [0, 1e6, 2e6, 3e6, 4e6, 5e6]);
    assert.deepEqual(niceTicks([-120, 300], 3), [-200, 0, 200, 400]);
    assert.deepEqual(niceTicks([0], 5), [0, 1]);
    const all = niceTicks([-88_000], 3);
    assert.ok((all[0] ?? 0) <= -88_000 && (all.at(-1) ?? -1) >= 0);
});

test('amount input', () => {
    assert.equal(parseYen('1,250,000'), 1250000);
    assert.equal(parseYen('１２５００００円'), 1250000);
    assert.equal(parseYen('￥-5,000'), -5000);
    assert.equal(parseYen('0'), 0);
    // Digit grouping and numerals of each language
    for (const text of [
        '1.250.000',
        '1 250 000',
        '1’250’000',
        '12,50,000',
        '١٬٢٥٠٬٠٠٠',
        '۱۲۵۰۰۰۰',
    ]) {
        assert.equal(parseYen(text), 1250000, text);
    }
    // Do not read values that may be decimals or that mix separators
    for (const bad of ['1,5', '1.25', '1.250,00', '1,250.000', '1250,00']) {
        assert.equal(parseYen(bad), null, bad);
    }
    for (const bad of ['', '  ', 'abc', '1.5', '1-2', '--1']) assert.equal(parseYen(bad), null);
});
