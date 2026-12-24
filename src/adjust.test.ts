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

test('saving the difference makes the balance match on the given date and leaves earlier balances unchanged', async () => {
    const ledger = sampleLedger(today, 2);
    const before = balanceOn(ledger, 1, '2025-11-09');
    const plan = await adjust(ledger, '2025-11-10', 5_000_000);
    assert.equal(plan.action, 'create');
    assert.equal(plan.category?.key, 'salary');
    assert.equal(balanceOn(ledger, 1, '2025-11-10'), 5_000_000);
    assert.equal(balanceOn(ledger, 1, '2025-11-09'), before);
});

test('re-entering a balance updates instead of adding, and restoring the original deletes the adjustment', async () => {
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

test('writes nothing if the balance already matches', async () => {
    const ledger = sampleLedger(today, 1);
    ledger.requests = [];
    const plan = await adjust(ledger, today, balanceOn(ledger, 1, today));
    assert.equal(plan.action, 'none');
    assert.ok(ledger.requests.every((name) => name.startsWith('GET')));
});

test('handles negative balances (credit cards)', async () => {
    const ledger = sampleLedger(today, 1);
    await adjust(ledger, '2026-06-10', -45_000, 4);
    assert.equal(balanceOn(ledger, 4, '2026-06-10'), -45_000);
});

test('includes private transactions even right after switching from shared to personal mode', async () => {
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

test('notices when the amount or category changes after confirmation', async () => {
    const ledger = sampleLedger(today, 1);
    const request: Request = { accountId: 1, date: today, target: 1, today };
    const loader = createLoader(ledger.api, '1', null);
    const plan = await preparePlan(ledger.api, loader, request, 'ja', signal);
    assert.ok(samePlan(plan, await preparePlan(ledger.api, loader, request, 'ja', signal)));
    assert.ok(!samePlan(plan, { ...plan, category: { key: 'other', name: '' } }));
    ledger.add(today, 1, 10);
    assert.ok(!samePlan(plan, await preparePlan(ledger.api, loader, request, 'ja', signal)));
});

test('aborts when there are duplicate adjustments', async () => {
    const ledger = sampleLedger(today, 1);
    ledger.add('2026-06-01', 1, 1, { title: ADJUSTMENT_TITLE });
    ledger.add('2026-06-01', 1, 2, { title: ADJUSTMENT_TITLE });
    await assert.rejects(adjust(ledger, '2026-06-01', 0), /error\.duplicate/);
});

test('resending the same key does not save twice', async () => {
    const ledger = sampleLedger(today, 1);
    const request: Request = { accountId: 1, date: today, target: 1, today };
    const loader = createLoader(ledger.api, '1', null);
    const plan = await preparePlan(ledger.api, loader, request, 'ja', signal);
    await applyPlan(ledger.api, plan, request, 'same');
    await applyPlan(ledger.api, plan, request, 'same');
    assert.equal(adjustments(ledger).length, 1);
});

test('date validation', () => {
    const at = (date: string) => validateRequest({ accountId: 1, date, target: 0, today });
    assert.equal(at(today), null);
    assert.equal(at('2016-07-01'), null);
    assert.equal(at('2016-06-30'), 'error.too_old');
    assert.equal(at('2026-06-16'), 'error.future');
    assert.equal(at(''), 'error.date');
});
