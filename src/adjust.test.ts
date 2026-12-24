import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ledger, sampleLedger } from '../dev/ledger.ts';
import {
    ADJUSTMENT_TITLE,
    type Request,
    applyPlan,
    defaultCategory,
    needsCategory,
    preparePlan,
    validateRequest,
} from './adjust.ts';
import { createLoader } from './loader.ts';

const today = '2026-06-15';
const { signal } = new AbortController();

const balanceOn = (ledger: Ledger, id: number, date: string): number =>
    ledger.rows
        .filter((row) => row.account_id === id && row.date <= date && !row.is_pending)
        .reduce(
            (sum, row) => sum + row.amount,
            ledger.accounts.find((account) => account.id === id)?.starting_balance ?? 0,
        );

let key = 0;
async function adjust(ledger: Ledger, date: string, target: number, accountId = 1) {
    const request: Request = { accountId, date, target, today };
    const loader = createLoader(ledger.api, '1', null);
    const plan = await preparePlan(loader, request, signal);
    const category = needsCategory(plan)
        ? await defaultCategory(ledger.api, plan.amount, signal)
        : null;
    key += 1;
    await applyPlan(ledger.api, plan, request, category, `key-${key}`);
    return { plan, category };
}
const adjustments = (ledger: Ledger) => ledger.rows.filter((row) => row.title === ADJUSTMENT_TITLE);

test('差額を登録すると指定日の残高が一致し、それより前は変わらない', async () => {
    const ledger = sampleLedger(today, 2);
    const before = balanceOn(ledger, 1, '2025-11-09');
    const { plan, category } = await adjust(ledger, '2025-11-10', 5_000_000);
    assert.equal(plan.action, 'create');
    assert.equal(category?.key, 'salary');
    assert.equal(balanceOn(ledger, 1, '2025-11-10'), 5_000_000);
    assert.equal(balanceOn(ledger, 1, '2025-11-09'), before);
});

test('入力し直しは追加ではなく更新。元に戻せば削除', async () => {
    const ledger = sampleLedger(today, 1);
    const original = balanceOn(ledger, 1, '2026-05-20');
    await adjust(ledger, '2026-05-20', original + 1000);
    const again = await adjust(ledger, '2026-05-20', original + 3000);
    assert.equal(again.plan.action, 'update');
    assert.equal(again.category, null); // 符号が同じなら、利用者が直したカテゴリを残す
    assert.deepEqual(
        adjustments(ledger).map((row) => row.amount),
        [3000],
    );
    const flipped = await adjust(ledger, '2026-05-20', original - 500);
    assert.equal(flipped.category?.key, 'housing');
    assert.equal(balanceOn(ledger, 1, '2026-05-20'), original - 500);
    assert.equal((await adjust(ledger, '2026-05-20', original)).plan.action, 'delete');
    assert.equal(adjustments(ledger).length, 0);
});

test('一致していれば何も書き込まない', async () => {
    const ledger = sampleLedger(today, 1);
    ledger.requests = [];
    const { plan } = await adjust(ledger, today, balanceOn(ledger, 1, today));
    assert.equal(plan.action, 'none');
    assert.ok(ledger.requests.every((name) => name.startsWith('GET')));
});

test('マイナスの残高（クレジットカード）も扱える', async () => {
    const ledger = sampleLedger(today, 1);
    await adjust(ledger, '2026-06-10', -45_000, 4);
    assert.equal(balanceOn(ledger, 4, '2026-06-10'), -45_000);
});

test('調整が重複しているときは中止する', async () => {
    const ledger = sampleLedger(today, 1);
    ledger.add('2026-06-01', 1, 1, { title: ADJUSTMENT_TITLE });
    ledger.add('2026-06-01', 1, 2, { title: ADJUSTMENT_TITLE });
    await assert.rejects(adjust(ledger, '2026-06-01', 0), /二重計上/);
});

test('同じキーの再送で二重登録しない', async () => {
    const ledger = sampleLedger(today, 1);
    const request: Request = { accountId: 1, date: today, target: 1, today };
    const plan = await preparePlan(createLoader(ledger.api, '1', null), request, signal);
    const category = { key: 'housing', name: '住居' };
    await applyPlan(ledger.api, plan, request, category, 'same');
    await applyPlan(ledger.api, plan, request, category, 'same');
    assert.equal(adjustments(ledger).length, 1);
});

test('日付の検査', () => {
    const at = (date: string) => validateRequest({ accountId: 1, date, target: 0, today });
    assert.equal(at(today), null);
    assert.equal(at('2016-07-01'), null);
    assert.match(at('2016-06-30') ?? '', /10年/);
    assert.match(at('2026-06-16') ?? '', /未来/);
    assert.match(at('') ?? '', /入力/);
});
