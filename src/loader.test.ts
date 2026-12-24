import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ledger, sampleLedger } from '../dev/ledger.ts';
import { CACHE_KEY, type Store, createLoader } from './loader.ts';
import { buildView, monthEnd, recentMonths } from './logic.ts';

const TODAY = '2026-06-15';
const clock = () => new Date(2026, 5, 15, 12);
const { signal } = new AbortController();

class MemoryStore implements Store {
    data = new Map<string, string>();
    getItem = (key: string): string | null => this.data.get(key) ?? null;
    setItem = (key: string, value: string): void => void this.data.set(key, value);
    removeItem = (key: string): void => void this.data.delete(key);
}

const budgetCalls = (ledger: Ledger): string[] =>
    ledger.requests.filter((name) => name.startsWith('GET /budget?'));

/** Compares the module's results with the correct balances obtained by walking through the ledger directly. */
function assertCorrect(
    ledger: Ledger,
    result: Parameters<typeof buildView>[0],
    range: number,
): void {
    const view = buildView(result, range);
    assert.ok(view);
    for (const point of view.points) {
        const expected = ledger.accounts.reduce(
            (sum, account) =>
                sum +
                account.starting_balance +
                ledger.rows
                    .filter((row) => row.account_id === account.id && row.date <= point.date)
                    .reduce((total, row) => total + (row.is_pending ? 0 : row.amount), 0),
            0,
        );
        assert.equal(point.total, expected, point.date);
    }
}

test('初回: 共有モードは1か月1リクエスト、同時に6件まで', async () => {
    const ledger = sampleLedger(TODAY, 3);
    ledger.latency = 5;
    const loader = createLoader(ledger.api, '1', new MemoryStore(), clock);
    assert.equal(loader.cached(), null);
    const result = await loader.load({ range: 12, signal });
    assert.equal(budgetCalls(ledger).length, 12);
    assert.equal(ledger.maxActive, 6);
    assertCorrect(ledger, result, 12);
});

test('2回目: 保存した内容をすぐ返し、最近2か月だけ読み直す', async () => {
    const ledger = sampleLedger(TODAY, 3);
    const store = new MemoryStore();
    await createLoader(ledger.api, '1', store, clock).load({ range: 24, signal });
    ledger.requests = [];
    ledger.add('2026-06-14', 1, -1234);

    const loader = createLoader(ledger.api, '1', store, clock);
    const cached = loader.cached();
    assert.ok(cached && buildView(cached, 24)?.points.length === 24);
    const result = await loader.load({ range: 24, signal });
    assert.equal(budgetCalls(ledger).length, 2);
    assertCorrect(ledger, result, 24);
});

test('古い月の取引が変わったら気づいて読み直す', async () => {
    const ledger = sampleLedger(TODAY, 3);
    const store = new MemoryStore();
    await createLoader(ledger.api, '1', store, clock).load({ range: 12, signal });
    ledger.add('2025-09-03', 2, 50_000);
    const result = await createLoader(ledger.api, '1', store, clock).load({ range: 12, signal });
    assertCorrect(ledger, result, 12);
});

test('月が替わっても、保存した内容を使って正しく計算する', async () => {
    const ledger = sampleLedger('2026-08-20', 3);
    const later = ledger.rows.filter((row) => row.date > TODAY);
    ledger.rows = ledger.rows.filter((row) => row.date <= TODAY);
    ledger.today = TODAY;
    const store = new MemoryStore();
    await createLoader(ledger.api, '1', store, clock).load({ range: 12, signal });
    ledger.rows.push(...later);
    ledger.today = '2026-08-20';
    const next = createLoader(ledger.api, '1', store, () => new Date(2026, 7, 20));
    assertCorrect(ledger, await next.load({ range: 12, signal }), 12);
});

test('開いた月に定期取引が作られても残高が合う', async () => {
    const ledger = sampleLedger(TODAY, 1);
    ledger.recurring = { account_id: 1, amount: -7000, day: '05' };
    const loader = createLoader(ledger.api, '1', new MemoryStore(), clock);
    assertCorrect(ledger, await loader.load({ range: 6, signal }), 6);
});

test('期間を延ばすと不足分だけ、再読み込みは全部を読む', async () => {
    const ledger = sampleLedger(TODAY, 3);
    const loader = createLoader(ledger.api, '1', new MemoryStore(), clock);
    await loader.load({ range: 12, signal });
    ledger.requests = [];
    assertCorrect(ledger, await loader.load({ range: 24, signal }), 24);
    assert.equal(budgetCalls(ledger).length, 2 + 12);
    ledger.requests = [];
    await loader.load({ range: 24, force: true, signal });
    assert.equal(budgetCalls(ledger).length, 24);
});

test('個人別モード: 自分の非公開と家族の共有を重複なく合わせる', async () => {
    const ledger = sampleLedger(TODAY, 1);
    ledger.mode = 'personal';
    ledger.add('2026-06-02', 1, 11, { visibility: 'private' });
    ledger.add('2026-06-03', 1, 22, { owner: 2 });
    const loader = createLoader(ledger.api, '1', new MemoryStore(), clock);
    const result = await loader.load({ range: 6, signal });
    assert.equal(budgetCalls(ledger).length, 12);
    assertCorrect(ledger, result, 6);
});

test('別の利用者や壊れたキャッシュは使わない', async () => {
    const ledger = sampleLedger(TODAY, 1);
    const store = new MemoryStore();
    await createLoader(ledger.api, '1', store, clock).load({ range: 6, signal });
    assert.equal(createLoader(ledger.api, '2', store, clock).cached(), null);
    store.setItem(CACHE_KEY, '{"user":"1"');
    assert.equal(createLoader(ledger.api, '1', store, clock).cached(), null);
});

test('保存する内容に取引名を含めない', async () => {
    const ledger = sampleLedger(TODAY, 1);
    ledger.add('2026-06-01', 1, 5, { title: '秘密の買い物' });
    const store = new MemoryStore();
    await createLoader(ledger.api, '1', store, clock).load({ range: 12, signal });
    assert.ok(!store.getItem(CACHE_KEY)?.includes('秘密'));
});

test('途中経過は新しい月から正しい値で届く', async () => {
    const ledger = sampleLedger(TODAY, 2);
    ledger.latency = 2;
    let calls = 0;
    await createLoader(ledger.api, '1', null, clock).load({
        range: 24,
        signal,
        onProgress(partial) {
            calls += 1;
            assertCorrect(ledger, partial, 24);
        },
    });
    assert.ok(calls > 10);
});

test('失敗は伝え、中断もできる', async () => {
    const ledger = sampleLedger(TODAY, 1);
    ledger.failures = [{ status: 500, message: 'HTTP 500' }];
    const loader = createLoader(ledger.api, '1', null, clock);
    await assert.rejects(loader.load({ range: 6, signal }), /HTTP 500/);
    const controller = new AbortController();
    const running = loader.load({ range: 6, signal: controller.signal });
    controller.abort();
    await assert.rejects(running);
});

test('1か月でも失敗したら残りを中断し、その後は進捗を知らせない', async () => {
    const ledger = sampleLedger(TODAY, 3);
    ledger.latency = 5;
    const { get } = ledger.api;
    ledger.api.get = (path, opts) =>
        path.includes('month=2026-04') ? Promise.reject(new Error('HTTP 500')) : get(path, opts);
    let calls = 0;
    const loader = createLoader(ledger.api, '1', null, clock);
    const onProgress = () => void (calls += 1);
    await assert.rejects(loader.load({ range: 36, signal, onProgress }), /HTTP 500/);
    const before = [calls, ledger.requests.length];
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual([calls, ledger.requests.length], before);
});

test('読み込みに失敗しても、前回の内容から計算した残高は変わらない', async () => {
    const ledger = sampleLedger(TODAY, 1);
    const store = new MemoryStore();
    const first = createLoader(ledger.api, '1', store, clock);
    const shown = await first.load({ range: 6, signal });
    const second = createLoader(ledger.api, '1', store, clock);
    const cached = second.cached();
    assert.ok(cached);
    const expected = buildView(shown, 6);

    ledger.add('2026-06-14', 1, -50_000);
    const { get } = ledger.api;
    ledger.api.get = async (path, opts) => {
        const response = await get(path, opts);
        if (!path.includes('month=2026-05')) return response;
        await new Promise((resolve) => setTimeout(resolve, 30)); // fail after this month has arrived
        throw new Error('HTTP 500');
    };
    await assert.rejects(first.load({ range: 6, signal }), /HTTP 500/);
    await assert.rejects(second.load({ range: 6, signal }), /HTTP 500/);
    assert.deepEqual(buildView(shown, 6), expected);
    assert.deepEqual(buildView(cached, 6), expected);
});

test('429 は待ってから再試行する', async () => {
    const ledger = sampleLedger(TODAY, 1);
    ledger.failures = [{ status: 429, message: 'Too many requests' }];
    const loader = createLoader(ledger.api, '1', null, clock);
    assertCorrect(ledger, await loader.load({ range: 6, signal }), 6);
});

test('10年分でもキャッシュは localStorage の上限より十分小さい', async () => {
    const ledger = sampleLedger(TODAY, 10);
    const store = new MemoryStore();
    await createLoader(ledger.api, '1', store, clock).load({ range: 120, signal });
    assert.ok((store.getItem(CACHE_KEY)?.length ?? Infinity) < 500_000);
    assert.equal(recentMonths('2026-06', 120).at(-1), '2016-07');
    assert.equal(monthEnd('2016-07'), '2016-07-31');
});
