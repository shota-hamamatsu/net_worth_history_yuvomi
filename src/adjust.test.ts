import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ledger, sampleLedger } from '../dev/ledger.ts';
import {
    ADJUSTMENT_TITLE,
    type Request,
    applyPlan,
    preparePlan,
    samePlan,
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
    const plan = await preparePlan(ledger.api, loader, request, 'ja', signal);
    key += 1;
    await applyPlan(ledger.api, plan, request, `key-${key}`);
    return plan;
}
const adjustments = (ledger: Ledger) => ledger.rows.filter((row) => row.title === ADJUSTMENT_TITLE);

test('差額を登録すると指定日の残高が一致し、それより前は変わらない', async () => {
    const ledger = sampleLedger(today, 2);
    const before = balanceOn(ledger, 1, '2025-11-09');
    const plan = await adjust(ledger, '2025-11-10', 5_000_000);
    assert.equal(plan.action, 'create');
    assert.equal(plan.category?.key, 'salary');
    assert.equal(balanceOn(ledger, 1, '2025-11-10'), 5_000_000);
    assert.equal(balanceOn(ledger, 1, '2025-11-09'), before);
});

test('入力し直しは追加ではなく更新。元に戻せば削除', async () => {
    const ledger = sampleLedger(today, 1);
    const original = balanceOn(ledger, 1, '2026-05-20');
    await adjust(ledger, '2026-05-20', original + 1000);
    const again = await adjust(ledger, '2026-05-20', original + 3000);
    assert.equal(again.action, 'update');
    assert.equal(again.category, null); // keep the category the user corrected if the sign is the same
    assert.deepEqual(
        adjustments(ledger).map((row) => row.amount),
        [3000],
    );
    const flipped = await adjust(ledger, '2026-05-20', original - 500);
    assert.equal(flipped.category?.key, 'housing');
    assert.equal(balanceOn(ledger, 1, '2026-05-20'), original - 500);
    assert.equal((await adjust(ledger, '2026-05-20', original)).action, 'delete');
    assert.equal(adjustments(ledger).length, 0);
});

test('一致していれば何も書き込まない', async () => {
    const ledger = sampleLedger(today, 1);
    ledger.requests = [];
    const plan = await adjust(ledger, today, balanceOn(ledger, 1, today));
    assert.equal(plan.action, 'none');
    assert.ok(ledger.requests.every((name) => name.startsWith('GET')));
});

test('マイナスの残高（クレジットカード）も扱える', async () => {
    const ledger = sampleLedger(today, 1);
    await adjust(ledger, '2026-06-10', -45_000, 4);
    assert.equal(balanceOn(ledger, 4, '2026-06-10'), -45_000);
});

test('共有から個人別に変わった直後も、非公開の取引を含めて計算する', async () => {
    const ledger = sampleLedger(today, 1);
    const loader = createLoader(ledger.api, '1', null);
    await loader.load({ range: 1, signal });
    ledger.mode = 'personal';
    ledger.add(today, 1, -700, { visibility: 'private' });
    const date = '2026-06-10';
    const request: Request = { accountId: 1, date, target: 0, today };
    const plan = await preparePlan(ledger.api, loader, request, 'ja', signal);
    assert.equal(plan.ledger, balanceOn(ledger, 1, date));
});

test('確認後に金額やカテゴリが変わったら気づく', async () => {
    const ledger = sampleLedger(today, 1);
    const request: Request = { accountId: 1, date: today, target: 1, today };
    const loader = createLoader(ledger.api, '1', null);
    const plan = await preparePlan(ledger.api, loader, request, 'ja', signal);
    assert.ok(samePlan(plan, await preparePlan(ledger.api, loader, request, 'ja', signal)));
    assert.ok(!samePlan(plan, { ...plan, category: { key: 'other', name: '' } }));
    ledger.add(today, 1, 10);
    assert.ok(!samePlan(plan, await preparePlan(ledger.api, loader, request, 'ja', signal)));
});

test('調整が重複しているときは中止する', async () => {
    const ledger = sampleLedger(today, 1);
    ledger.add('2026-06-01', 1, 1, { title: ADJUSTMENT_TITLE });
    ledger.add('2026-06-01', 1, 2, { title: ADJUSTMENT_TITLE });
    await assert.rejects(adjust(ledger, '2026-06-01', 0), /error\.duplicate/);
});

test('同じキーの再送で二重登録しない', async () => {
    const ledger = sampleLedger(today, 1);
    const request: Request = { accountId: 1, date: today, target: 1, today };
    const loader = createLoader(ledger.api, '1', null);
    const plan = await preparePlan(ledger.api, loader, request, 'ja', signal);
    await applyPlan(ledger.api, plan, request, 'same');
    await applyPlan(ledger.api, plan, request, 'same');
    assert.equal(adjustments(ledger).length, 1);
});

test('日付の検査', () => {
    const at = (date: string) => validateRequest({ accountId: 1, date, target: 0, today });
    assert.equal(at(today), null);
    assert.equal(at('2016-07-01'), null);
    assert.equal(at('2016-06-30'), 'error.too_old');
    assert.equal(at('2026-06-16'), 'error.future');
    assert.equal(at(''), 'error.date');
});
