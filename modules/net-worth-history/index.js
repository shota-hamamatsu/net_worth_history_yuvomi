import { api } from '/api.js';
import { esc } from '/utils/html.js';

const YEN = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY', maximumFractionDigits: 0 });
const NUMBER = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 0 });
// v2 intentionally resets series choices: all individual accounts are checked by default.
const SERIES_STORAGE_KEY = 'yuvomi-net-worth-history.visible-series.v2';
const MONTH_CACHE_KEY = 'yuvomi-net-worth-history.month-cache.v1';
const ADJUSTMENT_ENTRY_TITLE = '資産推移モジュールによる残高調整';
const PAST_MONTH_CACHE_TTL = 24 * 60 * 60 * 1000;
const CURRENT_MONTH_CACHE_TTL = 2 * 60 * 1000;
const REQUEST_GAP_MS = 500;

function localDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
function shiftMonth(key, delta) {
  const [year, month] = key.split('-').map(Number);
  const date = new Date(year, month - 1 + delta, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}
function monthsBetween(start, end) {
  const result = [];
  let current = start;
  while (current <= end) {
    result.push(current);
    current = shiftMonth(current, 1);
  }
  return result;
}
function monthEnd(key) {
  const [year, month] = key.split('-').map(Number);
  return `${key}-${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`;
}
function formatMonth(key) {
  const [year, month] = key.split('-').map(Number);
  return `${year}年${month}月`;
}
function formatDate(key) {
  const [year, month, day] = key.split('-').map(Number);
  return `${year}年${month}月${day}日`;
}
function shiftDate(key, delta) {
  const [year, month, day] = key.split('-').map(Number);
  const date = new Date(year, month - 1, day + delta);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function datesBetween(start, end) {
  const dates = [];
  let current = start;
  while (current <= end) {
    dates.push(current);
    current = shiftDate(current, 1);
  }
  return dates;
}
function formatCompactYen(value) {
  if (Math.abs(value) < 0.5) return '0円';
  return `${NUMBER.format(Math.round(value / 10000))}万円`;
}
function formatSignedYen(value) {
  if (value > 0) return `+${YEN.format(value)}`;
  if (value < 0) return `-${YEN.format(Math.abs(value))}`;
  return YEN.format(0);
}

// Read per-series visibility. New accounts default to visible, while any explicit
// user choices are preserved in localStorage. This helper must remain available
// before the initial render/load path calls it.
function readSeriesSelection(accounts) {
  let stored = {};
  try {
    const raw = localStorage.getItem(SERIES_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) stored = parsed;
  } catch { /* local storage may be blocked or contain invalid data */ }
  const storedAccounts = stored.accounts && typeof stored.accounts === 'object' && !Array.isArray(stored.accounts)
    ? stored.accounts : {};
  const accountSelection = {};
  for (const account of accounts) {
    const id = String(account.id);
    accountSelection[id] = typeof storedAccounts[id] === 'boolean' ? storedAccounts[id] : true;
  }
  return {
    total: typeof stored.total === 'boolean' ? stored.total : true,
    accounts: accountSelection,
  };
}

function safeSeriesStorageWrite(value) {
  try { localStorage.setItem(SERIES_STORAGE_KEY, JSON.stringify(value)); }
  catch { /* local storage may be blocked or full */ }
}
// Yuvomi's account current_balance is starting_balance plus all booked entries
// through today. Subtracting movements strictly after the entered date gives
// the ledger balance as of that date, using the same rows already loaded for the graph.
function sumAccountMovementsAfter(rowsByMonth, accountId, date, today) {
  let total = 0;
  for (const rows of rowsByMonth.values()) {
    for (const entry of rows) {
      if (entry?.is_pending === true || Number(entry?.is_pending) === 1) continue;
      if (String(entry?.account_id) !== String(accountId)) continue;
      if (typeof entry?.date !== 'string' || entry.date <= date || entry.date > today) continue;
      const amount = Number(entry.amount);
      if (Number.isFinite(amount)) total += amount;
    }
  }
  return total;
}
function makeHistory(accounts, rowsByMonth, months, today) {
  const currentMonth = today.slice(0, 7);
  const activeAccounts = accounts.filter((account) => !account.archived);
  const activeIds = new Set(activeAccounts.map((account) => Number(account.id)));
  const monthChanges = new Map();
  let earliestBudgetMonth = null;
  let earliestAccountMonth = null;

  for (const [month, rows] of rowsByMonth.entries()) {
    const byAccount = new Map();
    for (const entry of rows) {
      if (entry?.is_pending === true || Number(entry?.is_pending) === 1) continue;
      if (typeof entry?.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date) || entry.date > today) continue;
      const entryMonth = entry.date.slice(0, 7);
      if (!earliestBudgetMonth || entryMonth < earliestBudgetMonth) earliestBudgetMonth = entryMonth;
      const accountId = Number(entry.account_id);
      const amount = Number(entry.amount);
      if (!Number.isFinite(accountId) || !activeIds.has(accountId) || !Number.isFinite(amount)) continue;
      if (!earliestAccountMonth || entryMonth < earliestAccountMonth) earliestAccountMonth = entryMonth;
      byAccount.set(accountId, (byAccount.get(accountId) || 0) + amount);
    }
    monthChanges.set(month, byAccount);
  }

  const futureByAccount = new Map();
  const points = [];
  for (let i = months.length - 1; i >= 0; i -= 1) {
    const month = months[i];
    const balances = new Map();
    for (const account of activeAccounts) {
      const id = Number(account.id);
      if (month === currentMonth) {
        balances.set(id, Number(account.current_balance || 0));
      } else {
        // Reverse the account-linked transactions after this month from the current balance.
        // created_at is deliberately not used as a cut-off: the account may have been added
        // later while its transaction history contains earlier dates.
        balances.set(id, Number(account.current_balance || 0) - Number(futureByAccount.get(id) || 0));
      }
    }
    const total = [...balances.values()].reduce((sum, value) => sum + value, 0);
    const accountBalances = Object.fromEntries(activeAccounts.map((account) => [String(account.id), Math.round(balances.get(Number(account.id)) || 0)]));
    points[i] = { month, total: Math.round(total), accountBalances };

    const changes = monthChanges.get(month) || new Map();
    for (const [accountId, amount] of changes.entries()) {
      futureByAccount.set(accountId, (futureByAccount.get(accountId) || 0) + amount);
    }
  }
  return { points, earliestBudgetMonth, earliestAccountMonth };
}

// Daily points for the one-month view are reconstructed from current balances
// and account-linked daily transactions. No extra API requests are needed.
function makeDailyHistory(accounts, rowsByMonth, dates, today) {
  const activeAccounts = accounts.filter((account) => !account.archived);
  const activeIds = new Set(activeAccounts.map((account) => Number(account.id)));
  const transactionsByAccount = new Map();

  for (const rows of rowsByMonth.values()) {
    for (const entry of rows) {
      if (entry?.is_pending === true || Number(entry?.is_pending) === 1) continue;
      if (typeof entry?.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date) || entry.date > today) continue;
      const accountId = Number(entry.account_id);
      const amount = Number(entry.amount);
      if (!Number.isFinite(accountId) || !activeIds.has(accountId) || !Number.isFinite(amount)) continue;
      if (!transactionsByAccount.has(String(accountId))) transactionsByAccount.set(String(accountId), []);
      transactionsByAccount.get(String(accountId)).push({ date: entry.date, amount });
    }
  }
  for (const entries of transactionsByAccount.values()) entries.sort((a, b) => a.date.localeCompare(b.date));

  const sumMovements = (accountId, afterDate, throughDate) => {
    return (transactionsByAccount.get(String(accountId)) || [])
      .filter((entry) => entry.date > afterDate && entry.date <= throughDate)
      .reduce((sum, entry) => sum + entry.amount, 0);
  };

  return dates.map((date) => {
    const accountBalances = {};
    for (const account of activeAccounts) {
      const id = String(account.id);
      const balance = Number(account.current_balance || 0) - sumMovements(id, date, today);
      accountBalances[id] = Math.round(balance);
    }
    const total = Object.values(accountBalances).reduce((sum, value) => sum + value, 0);
    return { date, month: date.slice(0, 7), total: Math.round(total), accountBalances, daily: true };
  });
}

function chartSection(title, svg) {
  return `<section class="nwh-chart-section">
    <div class="nwh-chart-heading"><h3>${esc(title)}</h3></div>
    <div class="nwh-svg-host"><div class="nwh-tooltip" role="status" aria-live="polite" hidden></div>${svg}</div>
  </section>`;
}
function getSeriesValue(point, series) {
  if (series.type === 'account') return Number(point?.accountBalances?.[series.accountId] || 0);
  return Number(point?.[series.key] || 0);
}
function selectedSeriesFor(accounts, selection) {
  const series = [];
  if (selection.total) series.push({ key: 'total', type: 'summary', label: '世帯総資産', className: 'nwh-total-line' });
  for (const [accountIndex, account] of accounts.entries()) {
    const id = String(account.id);
    if (!selection.accounts[id]) continue;
    const colorClass = `nwh-account-color-${accountIndex % 8}`;
    series.push({ key: `account:${id}`, type: 'account', accountId: id, label: account.name || `口座 ${id}`, className: colorClass });
  }
  return series;
}
function buildLineChart(points, series, daily = false) {
  if (!points.length) return '<p class="nwh-empty">表示できる履歴がありません。</p>';
  if (!series.length) return '<p class="nwh-empty">「グラフに表示する項目」を開いて表示したい項目を選択してください。</p>';
  const height = 390;
  // Keep a usable point spacing on long time ranges; the SVG host can scroll horizontally.
  const width = points.length > 36 ? Math.max(1000, points.length * 28 + 130) : 1000;
  const svgWidthStyle = points.length > 36 ? ` style="width:${width}px;max-width:none"` : '';
  const pad = { left: 102, right: 28, top: 28, bottom: 62 };
  const plotW = width - pad.left - pad.right, plotH = height - pad.top - pad.bottom;
  const values = points.flatMap((point) => series.map((s) => getSeriesValue(point, s)));
  const peak = Math.max(0, ...values);
  // Use clear, rounded y-axis ticks in million-yen units (multiples of 1/2/5 × 10^n).
  // Aim for around five intervals while keeping the lower bound fixed at zero.
  const rawStep = Math.max(1000000, peak / 5);
  const stepBase = 10 ** Math.floor(Math.log10(rawStep));
  const stepMultiplier = [1, 2, 5, 10].find((candidate) => candidate * stepBase >= rawStep) || 10;
  const tickStep = Math.max(1000000, stepMultiplier * stepBase);
  const max = peak > 0 ? Math.max(tickStep, Math.ceil((peak * 1.08) / tickStep) * tickStep) : tickStep;
  const xFor = (i) => pad.left + (points.length <= 1 ? plotW / 2 : i * plotW / (points.length - 1));
  // The lower bound is explicitly fixed at zero, independent of the data range.
  const yFor = (value) => pad.top + (1 - Math.max(0, value) / max) * plotH;
  const ticks = [];
  for (let value = max; value >= 0; value -= tickStep) ticks.push(value);
  const grid = ticks.map((value) => {
    const y = yFor(value);
    const label = value === 0 ? '0円' : formatCompactYen(value);
    return `<line class="${value === 0 ? 'nwh-zero-grid' : 'nwh-grid'}" x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" />
      <text class="nwh-axis" x="${pad.left - 12}" y="${y + 5}" text-anchor="end">${esc(label)}</text>`;
  }).join('');
  const labelEvery = daily
    ? (points.length <= 10 ? 1 : points.length <= 20 ? 2 : 5)
    : (points.length <= 12 ? 1 : points.length <= 36 ? 3 : 6);
  const labels = points.map((point, i) => {
    if (i !== 0 && i !== points.length - 1 && i % labelEvery !== 0) return '';
    const label = daily ? point.date.slice(5).replace('-', '/') : point.month.slice(2).replace('-', '/');
    return `<text class="nwh-axis nwh-xaxis" x="${xFor(i)}" y="${height - 23}" text-anchor="middle">${esc(label)}</text>`;
  }).join('');
  const paths = series.map((s) => {
    const d = points.map((point, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(2)} ${yFor(getSeriesValue(point, s)).toFixed(2)}`).join(' ');
    const dots = points.map((point, i) => {
      const value = getSeriesValue(point, s);
      const tip = `${daily ? formatDate(point.date) : formatMonth(point.month)}\n${s.label}: ${YEN.format(value)}`;
      return `<circle class="nwh-dot ${s.className}" cx="${xFor(i)}" cy="${yFor(value)}" r="9" tabindex="0" focusable="true" data-tooltip="${esc(tip)}" aria-label="${esc(tip.replace('\n', '、'))}"><title>${esc(tip.replace('\n', ' — '))}</title></circle>`;
    }).join('');
    return `<path class="nwh-line ${s.className}" d="${d}" />${dots}`;
  }).join('');
  const legend = series.map((s) => `<span class="nwh-legend-item"><i class="nwh-legend-line ${s.className}"></i>${esc(s.label)}</span>`).join('');
  const svg = `<svg class="nwh-svg"${svgWidthStyle} viewBox="0 0 ${width} ${height}" role="img" aria-label="資産推移。縦軸は0円からです。">${grid}${paths}${labels}</svg>`;
  return `${chartSection('資産推移', svg)}<div class="nwh-legend">${legend}</div>`;
}
function buildDeltaChart(points, fullPointsByKey, series, daily = false) {
  if (!points.length) return '';
  if (!series.length) return `<p class="nwh-empty">${daily ? '前日比' : '前月比'}を表示する項目を選択してください。</p>`;
  const deltas = points.map((point) => {
    const previousKey = daily ? shiftDate(point.date, -1) : shiftMonth(point.month, -1);
    const previous = fullPointsByKey.get(previousKey);
    const values = {};
    for (const s of series) values[s.key] = previous ? getSeriesValue(point, s) - getSeriesValue(previous, s) : null;
    return { month: point.month, date: point.date, values };
  });
  const allDeltas = deltas.flatMap((point) => series.map((s) => point.values[s.key])).filter((n) => n !== null);
  if (!allDeltas.length) return `<p class="nwh-empty">${daily ? '前日' : '前月'}と比較できる${daily ? '日' : '月'}がありません。</p>`;
  const peak = Math.max(0, ...allDeltas.map((n) => Math.abs(n)));
  // Use readable, symmetric major ticks in increments of at least 1,000,000 yen.
  // The nice step is selected from 1/2/5 × powers of ten (e.g. 100, 200, 500万円).
  const rawStep = Math.max(1000000, (peak * 1.08) / 2);
  const tickBase = 10 ** Math.floor(Math.log10(rawStep));
  const tickMultiplier = [1, 2, 5, 10].find((candidate) => candidate * tickBase >= rawStep) || 10;
  const tickStep = Math.max(1000000, tickMultiplier * tickBase);
  const max = tickStep * 2;
  const height = 330;
  // Reserve about 28 SVG units per month for long ranges; this makes monthly bars readable.
  const width = deltas.length > 36 ? Math.max(1000, deltas.length * 28 + 130) : 1000;
  const svgWidthStyle = deltas.length > 36 ? ` style="width:${width}px;max-width:none"` : '';
  const pad = { left: 102, right: 28, top: 22, bottom: 58 };
  const plotW = width - pad.left - pad.right, plotH = height - pad.top - pad.bottom;
  const barGroupW = plotW / Math.max(1, deltas.length);
  const xFor = (i) => pad.left + i * barGroupW;
  const yFor = (value) => pad.top + ((max - value) / (2 * max)) * plotH;
  const zeroY = yFor(0);
  const ticks = [max, tickStep, 0, -tickStep, -max];
  const grid = ticks.map((value) => {
    const y = yFor(value);
    return `<line class="${value === 0 ? 'nwh-zero-grid' : 'nwh-grid'}" x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" />
      <text class="nwh-axis" x="${pad.left - 12}" y="${y + 5}" text-anchor="end">${esc(value === 0 ? '0円' : formatSignedCompactYen(value))}</text>`;
  }).join('');
  // Adapt bar thickness to the selected range: wider for short ranges, narrower
  // for long ranges. Leave room for multiple selected series within each month.
  const monthBarWidth = Math.min(52, Math.max(3, barGroupW * 0.94));
  const gap = series.length > 1 ? Math.min(2.5, (monthBarWidth * 0.07) / (series.length - 1)) : 0;
  const barW = Math.max(0.65, (monthBarWidth - Math.max(0, series.length - 1) * gap) / Math.max(1, series.length));
  const bars = deltas.map((point, i) => series.map((s, seriesIndex) => {
    const value = point.values[s.key];
    if (value === null) return '';
    const totalBarsW = series.length * barW + Math.max(0, series.length - 1) * gap;
    const x = xFor(i) + (barGroupW - totalBarsW) / 2 + seriesIndex * (barW + gap);
    const y = value >= 0 ? yFor(value) : zeroY;
    const h = Math.max(1, Math.abs(yFor(value) - zeroY));
    const tip = `${daily ? formatDate(point.date) : formatMonth(point.month)}\n${s.label} ${daily ? '前日比' : '前月比'}: ${formatSignedYen(value)}`;
    return `<rect class="nwh-bar ${value > 0 ? 'nwh-positive' : value < 0 ? 'nwh-negative' : 'nwh-neutral'}" x="${x}" y="${y}" width="${barW}" height="${h}" rx="1" tabindex="0" focusable="true" data-tooltip="${esc(tip)}" aria-label="${esc(tip.replace('\n', '、'))}"><title>${esc(tip.replace('\n', ' — '))}</title></rect>`;
  }).join('')).join('');
  const labelEvery = daily
    ? (deltas.length <= 10 ? 1 : deltas.length <= 20 ? 2 : 5)
    : (deltas.length <= 12 ? 1 : deltas.length <= 36 ? 3 : 6);
  const labels = deltas.map((point, i) => {
    if (i !== 0 && i !== deltas.length - 1 && i % labelEvery !== 0) return '';
    const label = daily ? point.date.slice(5).replace('-', '/') : point.month.slice(2).replace('-', '/');
    return `<text class="nwh-axis nwh-xaxis" x="${xFor(i) + barGroupW / 2}" y="${height - 21}" text-anchor="middle">${esc(label)}</text>`;
  }).join('');
  const chartTitle = daily ? '前日比の増減' : '前月比の増減';
  const svg = `<svg class="nwh-svg"${svgWidthStyle} viewBox="0 0 ${width} ${height}" role="img" aria-label="${daily ? '前日' : '前月'}からの資産増減。増加は緑、減少は赤です。">${grid}${bars}${labels}</svg>`;
  return `${chartSection(chartTitle, svg)}<div class="nwh-legend nwh-legend-delta"><span class="nwh-legend-item"><i class="nwh-legend-box nwh-positive"></i>増加</span><span class="nwh-legend-item"><i class="nwh-legend-box nwh-negative"></i>減少</span></div>`;
}

function formatSignedCompactYen(value) {
  const abs = formatCompactYen(Math.abs(value));
  if (value > 0) return `+${abs}`;
  if (value < 0) return `−${abs}`;
  return '0円';
}

function abortableDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The operation was aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new DOMException('The operation was aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isRateLimitError(error) {
  const status = Number(error?.status || error?.response?.status || error?.response?.data?.status || 0);
  const message = String(error?.message || error?.response?.data?.error || error?.response?.data?.message || '');
  return status === 429 || /too many requests|rate.?limit|リクエストが多すぎ/i.test(message);
}

async function getWithBackoff(path, signal) {
  const backoffMs = [1500, 3500, 7000];
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await api.get(path, { signal });
    } catch (error) {
      if (signal?.aborted || !isRateLimitError(error) || attempt >= backoffMs.length) throw error;
      await abortableDelay(backoffMs[attempt], signal);
    }
  }
}

function readMonthCache() {
  try {
    const parsed = JSON.parse(localStorage.getItem(MONTH_CACHE_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}
function writeMonthCache(cache) {
  try { localStorage.setItem(MONTH_CACHE_KEY, JSON.stringify(cache)); } catch { /* storage may be full or unavailable */ }
}
function clearMonthCache() {
  try { localStorage.removeItem(MONTH_CACHE_KEY); } catch { /* storage may be unavailable */ }
}
function slimEntry(entry) {
  return {
    id: entry?.id,
    title: entry?.title,
    date: entry?.date,
    amount: entry?.amount,
    category: entry?.category,
    subcategory: entry?.subcategory,
    visibility: entry?.visibility,
    account_id: entry?.account_id,
    is_pending: entry?.is_pending,
    is_recurring: entry?.is_recurring,
    recurrence_parent_id: entry?.recurrence_parent_id,
    transfer_entry_id: entry?.transfer_entry_id,
  };
}

async function fetchMonthEntries(month, currentMonth, signal, cache, forceRefresh = false) {
  const cached = cache[month];
  const ttl = month === currentMonth ? CURRENT_MONTH_CACHE_TTL : PAST_MONTH_CACHE_TTL;
  if (!forceRefresh && cached && Array.isArray(cached.entries) && Date.now() - Number(cached.savedAt || 0) < ttl) {
    return cached.entries;
  }

  // Serialize requests rather than issuing a burst of 8 requests. Keep a small gap
  // between requests to avoid exhausting the Yuvomi server or a reverse-proxy limit.
  const mineResponse = await getWithBackoff(`/budget?month=${encodeURIComponent(month)}&scope=mine`, signal);
  await abortableDelay(REQUEST_GAP_MS, signal);
  const householdResponse = await getWithBackoff(`/budget?month=${encodeURIComponent(month)}&scope=household`, signal);
  const byId = new Map();
  for (const response of [mineResponse, householdResponse]) {
    const rows = Array.isArray(response?.data) ? response.data : [];
    for (const entry of rows) {
      if (entry?.id !== undefined && entry?.id !== null) byId.set(String(entry.id), slimEntry(entry));
    }
  }
  cache[month] = { savedAt: Date.now(), entries: [...byId.values()] };
  writeMonthCache(cache);
  await abortableDelay(REQUEST_GAP_MS, signal);
  return cache[month].entries;
}

function renderSeriesOptions(container, accounts, selection, onChange) {
  const aggregateOptions = [
    { key: 'total', label: '世帯総資産' },
  ];
  const aggregateMarkup = aggregateOptions.map((item) => `<label class="nwh-series-option"><input class="nwh-series-checkbox" type="checkbox" data-series-type="summary" data-series-key="${item.key}" ${selection[item.key] ? 'checked' : ''}><span>${esc(item.label)}</span></label>`).join('');
  const accountMarkup = accounts.filter((account) => !account.archived).map((account) => {
    const id = String(account.id);
    return `<label class="nwh-series-option"><input class="nwh-series-checkbox" type="checkbox" data-series-type="account" data-account-id="${esc(id)}" ${selection.accounts[id] ? 'checked' : ''}><span>${esc(account.name || `口座 ${id}`)}<small>${esc(YEN.format(Number(account.current_balance || 0)))}</small></span></label>`;
  }).join('');
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `<div class="nwh-series-group"><strong>集計線</strong><div class="nwh-series-grid">${aggregateMarkup}</div></div><div class="nwh-series-group"><strong>個別口座</strong><div class="nwh-series-grid">${accountMarkup || '<p class="nwh-empty">表示できる口座がありません。</p>'}</div></div>`);
  container.querySelectorAll('.nwh-series-checkbox').forEach((input) => {
    input.addEventListener('change', () => {
      if (input.dataset.seriesType === 'account') {
        const id = input.dataset.accountId;
        if (id) selection.accounts[id] = input.checked;
      } else {
        const key = input.dataset.seriesKey;
        if (key === 'total') selection.total = input.checked;
      }
      safeSeriesStorageWrite(selection);
      onChange();
    });
  });
}
function attachTooltips(panel, signal) {
  const tooltip = panel.querySelector('.nwh-tooltip');
  if (!tooltip) return;
  const targetFrom = (event) => event.target?.closest?.('[data-tooltip]');
  let activeTarget = null;
  const markTarget = (target) => {
    if (activeTarget && activeTarget !== target) {
      activeTarget.classList.remove('nwh-hovered');
      if (activeTarget.tagName?.toLowerCase() === 'circle') activeTarget.setAttribute('r', '9');
    }
    activeTarget = target || null;
    if (activeTarget) {
      activeTarget.classList.add('nwh-hovered');
      if (activeTarget.tagName?.toLowerCase() === 'circle') activeTarget.setAttribute('r', '13');
    }
  };
  const position = (target, event) => {
    const panelRect = panel.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    tooltip.hidden = false;
    tooltip.textContent = target.dataset.tooltip || '';
    const proposedX = event && Number.isFinite(event.clientX) ? event.clientX - panelRect.left + 12 : targetRect.left - panelRect.left + targetRect.width / 2 + 10;
    const proposedY = event && Number.isFinite(event.clientY) ? event.clientY - panelRect.top - tooltip.offsetHeight - 12 : targetRect.top - panelRect.top - tooltip.offsetHeight - 8;
    const maxX = Math.max(8, panel.clientWidth - tooltip.offsetWidth - 8);
    tooltip.style.left = `${Math.max(8, Math.min(proposedX, maxX))}px`;
    tooltip.style.top = `${Math.max(8, proposedY)}px`;
  };
  panel.addEventListener('pointerover', (event) => {
    const target = targetFrom(event);
    if (target) { markTarget(target); position(target, event); }
  }, { signal });
  panel.addEventListener('pointermove', (event) => {
    const target = targetFrom(event);
    if (target) position(target, event);
  }, { signal });
  panel.addEventListener('pointerout', (event) => {
    const from = targetFrom(event);
    const to = event.relatedTarget?.closest?.('[data-tooltip]');
    if (from && from !== to) {
      if (activeTarget === from) markTarget(null);
      if (to) { markTarget(to); position(to, event); }
      else tooltip.hidden = true;
    }
  }, { signal });
  panel.addEventListener('focusin', (event) => {
    const target = targetFrom(event);
    if (target) { markTarget(target); position(target, null); }
  }, { signal });
  panel.addEventListener('focusout', (event) => {
    const target = targetFrom(event);
    if (target) { markTarget(null); tooltip.hidden = true; }
  }, { signal });
}
export async function render(container, context) {
  const signal = context?.signal;
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <div class="page-toolbar page-toolbar--narrow"><h1 class="page-toolbar__title">資産推移</h1></div>
    <div class="app-page__body"><section class="page-section page-measure">
      <div class="nwh-module">
        <div class="nwh-toolbar">
          <label class="nwh-range-label" for="nwh-range">表示期間</label>
          <select id="nwh-range" class="nwh-range"><option value="1">1か月</option><option value="6">6か月</option><option value="12" selected>1年</option><option value="24">2年</option><option value="36">3年</option><option value="60">5年</option><option value="120">10年</option></select>
          <button type="button" class="nwh-refresh">再読み込み</button>
        </div>
        <section class="nwh-manual-entry" aria-labelledby="nwh-manual-title">
          <h3 id="nwh-manual-title">口座資産を入力</h3>
          <p class="nwh-manual-note">入力残高との差額を指定日付の通常の口座取引として登録します。プラスは収入、マイナスは支出に計上されます。</p>
          <div class="nwh-manual-controls">
            <label>口座<select class="nwh-manual-account" aria-label="口座"></select></label>
            <label>日付<input class="nwh-manual-date" type="date" aria-label="日付"></label>
            <label>金額（円）<input class="nwh-manual-amount" type="number" step="1" inputmode="numeric" placeholder="例：1250000" aria-label="金額（円）"></label>
            <button type="button" class="nwh-manual-apply">反映</button>
          </div>
          <p class="nwh-manual-status" role="status" aria-live="polite" hidden></p>
        </section>
        <p class="nwh-status" aria-live="polite">口座情報を読み込み中…</p>
        <p class="nwh-warning" hidden></p>
        <div class="nwh-summary" hidden>
          <div class="nwh-summary-primary-row">
            <div class="nwh-summary-card"><span>世帯総資産（現在）</span><strong class="nwh-current">—</strong></div>
            <div class="nwh-summary-card"><span>表示期間の世帯総資産増減</span><strong class="nwh-change">—</strong></div>
          </div>
          <div class="nwh-account-summary-section">
            <h3>個別口座（現在）</h3>
            <div class="nwh-account-summary-cards"></div>
          </div>
        </div>
        <div class="nwh-charts"></div>
        <details class="nwh-series-settings"><summary>グラフに表示する項目</summary><div class="nwh-series-options"><p class="nwh-empty">口座情報を読み込んでいます…</p></div></details>
        <details class="nwh-series-settings nwh-monthly-dropdown"><summary>月ごとの金額を見る</summary><div class="nwh-monthly-content"><div class="nwh-table-wrap"><table class="nwh-table"><thead><tr class="nwh-table-header"></tr></thead><tbody class="nwh-table-body"></tbody></table></div></div></details>
      </div>
    </section></div>`);

  const root = container.querySelector('.nwh-module');
  if (!root) return;
  const rangeSelect = root.querySelector('#nwh-range');
  const refreshButton = root.querySelector('.nwh-refresh');
  const status = root.querySelector('.nwh-status');
  const warning = root.querySelector('.nwh-warning');
  const summary = root.querySelector('.nwh-summary');
  const charts = root.querySelector('.nwh-charts');
  const tableHeader = root.querySelector('.nwh-table-header');
  const tableBody = root.querySelector('.nwh-table-body');
  const monthlyDetails = root.querySelector('.nwh-monthly-dropdown');
  const manualAccountSelect = root.querySelector('.nwh-manual-account');
  const manualDateInput = root.querySelector('.nwh-manual-date');
  const manualAmountInput = root.querySelector('.nwh-manual-amount');
  const manualApplyButton = root.querySelector('.nwh-manual-apply');
  const manualStatus = root.querySelector('.nwh-manual-status');
  const seriesSettings = root.querySelector('.nwh-series-settings');
  const seriesOptionsContainer = root.querySelector('.nwh-series-options');
  // Keep the period controls as the first item inside the page content section.
  // Moving them outside this section broke the shared left alignment and spacing.
  let running = false;
  let reloadVersion = 0;
  let activeLoadController = null;
  const monthCache = readMonthCache();
  let currentAccounts = [];
  let currentRowsByMonth = new Map();
  let currentMonths = [];
  let currentToday = localDateKey();
  let currentRangeStartMonth = shiftMonth(currentToday.slice(0, 7), -11);
  let seriesSelection = { total: true, accounts: {} };

  const fillManualAmount = () => {
    // A balance input is posted to the Yuvomi ledger. Do not prefill a value
    // from the legacy browser-only snapshot storage.
    manualAmountInput.value = '';
  };

  const populateManualSelectors = (accounts) => {
    const oldAccount = manualAccountSelect.value;
    const oldDate = manualDateInput.value;
    manualAccountSelect.replaceChildren();
    for (const account of accounts) {
      const option = document.createElement('option');
      option.value = String(account.id);
      option.textContent = account.name || `口座 ${account.id}`;
      manualAccountSelect.append(option);
    }
    if (accounts.some((account) => String(account.id) === oldAccount)) manualAccountSelect.value = oldAccount;
    const today = currentToday || localDateKey();
    manualDateInput.max = today;
    manualDateInput.min = `${shiftMonth(today.slice(0, 7), -119)}-01`;
    manualDateInput.value = oldDate && oldDate <= today && oldDate >= manualDateInput.min ? oldDate : today;
    fillManualAmount();
  };

  const updateDisplay = () => {
    if (!currentAccounts.length || !currentMonths.length) return;
    const historyInfo = makeHistory(currentAccounts, currentRowsByMonth, currentMonths, currentToday);
    const currentMonth = currentToday.slice(0, 7);
    const rangeStartMonth = currentRangeStartMonth || currentMonths[0];
    let dataStart = historyInfo.earliestBudgetMonth && historyInfo.earliestBudgetMonth > rangeStartMonth
      ? historyInfo.earliestBudgetMonth : rangeStartMonth;
    const dailyMode = String(rangeSelect.value) === '1';
    let points;
    let pointMap;
    let latest;
    let first;
    if (dailyMode) {
      const firstDay = `${currentMonth}-01`;
      const previousDay = shiftDate(firstDay, -1);
      // Include one preceding point for the first day's day-over-day comparison,
      // but only show days from the start of the current month in the main chart.
      const allDailyPoints = makeDailyHistory(currentAccounts, currentRowsByMonth, datesBetween(previousDay, currentToday), currentToday);
      points = allDailyPoints.filter((point) => point.date >= firstDay);
      pointMap = new Map(allDailyPoints.map((point) => [point.date, point]));
      latest = points.find((point) => point.date === currentToday) || points[points.length - 1];
      first = points[0] || latest;
    } else {
      points = historyInfo.points.filter((point) => point.month >= dataStart);
      pointMap = new Map(historyInfo.points.map((point) => [point.month, point]));
      latest = points.find((point) => point.month === currentMonth) || points[points.length - 1];
      first = points[0] || latest;
    }
    const currentTotal = currentAccounts.reduce((sum, account) => sum + Number(account.current_balance || 0), 0);
    const periodChange = latest && first ? currentTotal - first.total : 0;
    root.querySelector('.nwh-current').textContent = YEN.format(currentTotal);
    const accountSummary = root.querySelector('.nwh-account-summary-cards');
    accountSummary.replaceChildren();
    accountSummary.insertAdjacentHTML('beforeend', currentAccounts.map((account) => {
      const id = String(account.id);
      const balance = Number(account.current_balance || 0);
      return `<div class="nwh-summary-card nwh-account-summary-card"><span>${esc(account.name || `口座 ${id}`)}</span><strong>${esc(YEN.format(balance))}</strong></div>`;
    }).join(''));
    const changeEl = root.querySelector('.nwh-change');
    changeEl.textContent = formatSignedYen(periodChange);
    changeEl.classList.toggle('nwh-positive-text', periodChange > 0);
    changeEl.classList.toggle('nwh-negative-text', periodChange < 0);
    summary.hidden = false;

    const monthlySummary = monthlyDetails?.querySelector('summary');
    if (monthlySummary) monthlySummary.textContent = dailyMode ? '日ごとの金額を見る' : '月ごとの金額を見る';

    const visibleSeries = selectedSeriesFor(currentAccounts, seriesSelection);
    charts.replaceChildren();
    charts.insertAdjacentHTML('beforeend', `<section class="nwh-combined-chart-panel">${buildLineChart(points, visibleSeries, dailyMode)}${buildDeltaChart(points, pointMap, visibleSeries, dailyMode)}</section>`);
    charts.querySelectorAll('.nwh-svg-host').forEach((panel) => attachTooltips(panel, signal));

    tableHeader.replaceChildren();
    const headings = [dailyMode ? '日付' : '月', '世帯総資産', ...currentAccounts.map((account) => account.name || `口座 ${account.id}`), dailyMode ? '世帯総資産の前日比' : '世帯総資産の前月比'];
    tableHeader.insertAdjacentHTML('beforeend', headings.map((heading) => `<th>${esc(heading)}</th>`).join(''));
    tableBody.replaceChildren();
    tableBody.insertAdjacentHTML('beforeend', [...points].reverse().map((point) => {
      const previousKey = dailyMode ? shiftDate(point.date, -1) : shiftMonth(point.month, -1);
      const previous = pointMap.get(previousKey);
      const delta = previous ? point.total - previous.total : null;
      const accountCells = currentAccounts.map((account) => `<td class="nwh-amount">${esc(YEN.format(Number(point.accountBalances?.[String(account.id)] || 0)))}</td>`).join('');
      const label = dailyMode ? formatDate(point.date) : formatMonth(point.month);
      const isCurrent = dailyMode ? point.date === currentToday : point.month === currentMonth;
      return `<tr><td>${esc(label)}${isCurrent ? '（現在）' : ''}</td>
        <td class="nwh-amount">${esc(YEN.format(point.total))}</td>${accountCells}<td class="nwh-amount ${delta > 0 ? 'nwh-positive-text' : delta < 0 ? 'nwh-negative-text' : ''}">${delta === null ? '—' : esc(formatSignedYen(delta))}</td></tr>`;
    }).join(''));

    if (historyInfo.earliestBudgetMonth && historyInfo.earliestAccountMonth && historyInfo.earliestAccountMonth > historyInfo.earliestBudgetMonth) {
      warning.hidden = false;
      warning.textContent = `家計簿の取引は ${formatMonth(historyInfo.earliestBudgetMonth)} から見つかりましたが、有効な口座に紐づく取引は ${formatMonth(historyInfo.earliestAccountMonth)} からです。これより前の取引に口座が設定されていない場合、グラフの期間は表示できても、その取引による残高増減は計算に反映されません。Budgetで3〜7月の取引の「口座」欄をご確認ください。`;
    } else {
      warning.hidden = true;
      warning.textContent = '';
    }
    // Once the graph is ready, hide the transient loading/status line.
    status.textContent = '';
    status.hidden = true;
    manualStatus.hidden = true;
    manualStatus.textContent = '';
  };

  manualAccountSelect.addEventListener('change', fillManualAmount, { signal });
  manualDateInput.addEventListener('change', fillManualAmount, { signal });
  manualApplyButton.addEventListener('click', async () => {
    if (manualApplyButton.disabled) return;
    manualApplyButton.disabled = true;
    const accountId = String(manualAccountSelect.value || '');
    const date = String(manualDateInput.value || '');
    const month = date.slice(0, 7);
    const rawAmount = manualAmountInput.value.trim();
    const amount = Number(rawAmount);
    let transactionCommitted = false;
    let operationLabel = '';
    try {
      const minDate = manualDateInput.min || '1900-01-01';
      if (!accountId || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date > currentToday || date < minDate || rawAmount === '' || !Number.isFinite(amount)) {
        throw new Error('口座・日付・金額を正しく入力してください。日付は過去10年以内で指定してください。');
      }

      // Ensure the selected date and all later months are present in the graph
      // range. The load uses the existing rate-limited sequential fetch path.
      if (!currentMonths.includes(month) || month < currentRangeStartMonth) {
        const ageMonths = (Number(currentToday.slice(0, 4)) - Number(month.slice(0, 4))) * 12
          + (Number(currentToday.slice(5, 7)) - Number(month.slice(5, 7))) + 1;
        const allowedRanges = [1, 6, 12, 24, 36, 60, 120];
        const targetRange = allowedRanges.find((value) => value >= ageMonths);
        if (!targetRange) throw new Error('入力日が取得可能な過去10年の範囲外です。');
        rangeSelect.value = String(targetRange);
        manualStatus.textContent = '計算に必要な取引履歴を読み込んでいます…';
        manualStatus.hidden = false;
        await load();
        if (signal?.aborted) return;
      }
      if (!currentMonths.includes(month)) {
        throw new Error('入力日から今日までの取引履歴を読み込めませんでした。再読み込みしてからお試しください。');
      }

      // Refresh the account balance and the two boundary months used by the
      // calculation. Intermediate months stay on the module's 24-hour cache to
      // avoid a burst of requests for a long historical range.
      manualStatus.textContent = '口座残高と取引履歴を確認しています…';
      manualStatus.hidden = false;
      const accountResponse = await getWithBackoff('/budget/accounts', signal);
      const allAccounts = Array.isArray(accountResponse?.data?.accounts) ? accountResponse.data.accounts : [];
      currentAccounts = allAccounts.filter((item) => !item.archived);
      const account = currentAccounts.find((item) => String(item.id) === accountId);
      if (!account) throw new Error('選択した口座が見つかりません。');

      const currentMonth = currentToday.slice(0, 7);
      const monthsToRefresh = [...new Set([month, currentMonth])];
      for (const refreshMonth of monthsToRefresh) {
        const freshRows = await fetchMonthEntries(refreshMonth, currentMonth, signal, monthCache, true);
        currentRowsByMonth.set(refreshMonth, freshRows);
      }
      if (signal?.aborted) return;

      const currentBalance = Number(account.current_balance);
      if (!Number.isFinite(currentBalance)) {
        throw new Error('口座の現在残高を読み取れませんでした。');
      }

      // Reconstruct the account's ledger balance at the chosen date from its
      // current balance minus booked movements strictly after that date.
      // Applying the difference as a transaction dated on the chosen date
      // leaves every earlier day/month untouched.
      const movementsAfterDate = sumAccountMovementsAfter(currentRowsByMonth, accountId, date, currentToday);
      const ledgerBalanceAtDate = currentBalance - movementsAfterDate;
      const targetBalance = Math.round(amount);
      const correction = Math.round(targetBalance - ledgerBalanceAtDate);

      // Locate the module's own adjustment transaction for this exact account
      // and date. Re-entry updates it rather than adding the same correction again.
      const sameDayAdjustments = (currentRowsByMonth.get(month) || []).filter((entry) =>
        String(entry?.account_id) === accountId
        && entry?.date === date
        && entry?.title === ADJUSTMENT_ENTRY_TITLE
        && !(entry?.is_pending === true || Number(entry?.is_pending) === 1)
        && !(entry?.is_recurring === true || Number(entry?.is_recurring) === 1)
        && !entry?.recurrence_parent_id
        && !entry?.transfer_entry_id
        && Number.isFinite(Number(entry?.id))
        && Number.isFinite(Number(entry?.amount))
      );
      if (sameDayAdjustments.length > 1) {
        throw new Error('同じ口座・日付の残高調整取引が複数見つかりました。二重計上を防ぐため保存を中止しました。Budgetで重複を確認してください。');
      }

      const existingAdjustment = sameDayAdjustments[0] || null;
      const oldAdjustmentAmount = existingAdjustment ? Number(existingAdjustment.amount) : 0;
      const nextAdjustmentAmount = Math.round((oldAdjustmentAmount + correction) * 100) / 100;

      if (!existingAdjustment && Math.abs(correction) < 0.5) {
        operationLabel = '差額が0円のため、調整取引は追加していません';
      } else if (existingAdjustment && Math.abs(correction) < 0.5) {
        operationLabel = '既存の残高調整取引で入力額に一致しているため変更していません';
      } else if (existingAdjustment && Math.abs(nextAdjustmentAmount) < 0.005) {
        manualStatus.textContent = '不要になった既存の残高調整取引を削除しています…';
        manualStatus.hidden = false;
        await api.delete(`/budget/${encodeURIComponent(existingAdjustment.id)}`, { signal });
        transactionCommitted = true;
        operationLabel = '既存の残高調整取引を削除しました';
      } else {
        // Yuvomi requires an income category for a positive entry and an expense
        // category for a negative entry. Use the first configured category of
        // the correct type, matching Yuvomi's own default-category ordering.
        const entryAmount = existingAdjustment ? nextAdjustmentAmount : correction;
        const entryType = entryAmount < 0 ? 'expense' : 'income';
        const categoryResponse = await getWithBackoff('/budget/categories', signal);
        const categories = Array.isArray(categoryResponse?.data) ? categoryResponse.data : [];
        const category = categories
          .filter((item) => item?.type === entryType && typeof item?.key === 'string')
          .sort((a, b) => (Number(a.sort_order) - Number(b.sort_order)) || String(a.name || '').localeCompare(String(b.name || '')))[0];
        if (!category?.key) throw new Error(`Yuvomiに${entryType === 'income' ? '収入' : '支出'}カテゴリが見つかりません。Budgetのカテゴリ設定をご確認ください。`);

        if (existingAdjustment) {
          manualStatus.textContent = '既存の残高調整取引を更新しています…';
          manualStatus.hidden = false;
          await api.put(`/budget/${encodeURIComponent(existingAdjustment.id)}`, {
            amount: nextAdjustmentAmount,
            category: category.key,
            subcategory: '',
          }, { signal });
          transactionCommitted = true;
          operationLabel = '既存の残高調整取引を更新しました';
        } else {
          manualStatus.textContent = '口座取引に残高調整を登録しています…';
          manualStatus.hidden = false;
          const idempotencyKey = `nwh-${accountId}-${date}-${targetBalance}`;
          await api.post('/budget', {
            title: ADJUSTMENT_ENTRY_TITLE,
            amount: correction,
            category: category.key,
            subcategory: '',
            date,
            account_id: Number(accountId),
            is_recurring: false,
            visibility: 'shared',
          }, {
            signal,
            headers: { 'Idempotency-Key': idempotencyKey },
          });
          transactionCommitted = true;
          operationLabel = '口座取引に残高調整を追加しました';
        }
      }

      // Refresh account balances and the affected months from Yuvomi so the
      // graph is redrawn from the same ledger that the other Budget screens use.
      manualStatus.textContent = '保存結果を確認しています…';
      manualStatus.hidden = false;
      const refreshedAccountResponse = await getWithBackoff('/budget/accounts', signal);
      const refreshedAccounts = Array.isArray(refreshedAccountResponse?.data?.accounts)
        ? refreshedAccountResponse.data.accounts : [];
      currentAccounts = refreshedAccounts.filter((item) => !item.archived);
      for (const refreshMonth of monthsToRefresh) {
        const freshRows = await fetchMonthEntries(refreshMonth, currentMonth, signal, monthCache, true);
        currentRowsByMonth.set(refreshMonth, freshRows);
      }
      if (signal?.aborted) return;

      updateDisplay();
      const refreshedAccount = currentAccounts.find((item) => String(item.id) === accountId);
      const signedDelta = formatSignedYen(correction);
      manualStatus.textContent = `${formatDate(date)}時点の「${account.name || `口座 ${accountId}`}」を${YEN.format(targetBalance)}に合わせました。${operationLabel}（差額 ${signedDelta}）。Yuvomiの口座残高と資産推移に反映しました。`;
      if (refreshedAccount && !Number.isFinite(Number(refreshedAccount.current_balance))) {
        manualStatus.textContent += ' ただし現在残高の再取得に失敗しています。Budget → Accounts もご確認ください。';
      }
      manualStatus.hidden = false;
    } catch (error) {
      if (signal?.aborted) return;
      const suffix = transactionCommitted
        ? ' 取引自体はYuvomiに保存済みです。再読み込みして反映状況をご確認ください。'
        : '';
      manualStatus.textContent = `保存できませんでした：${error?.message || '不明なエラー'}${suffix}`;
      manualStatus.hidden = false;
    } finally {
      manualApplyButton.disabled = false;
    }
  }, { signal });

  seriesSettings?.addEventListener('toggle', () => {
    if (seriesSettings.open) {
      requestAnimationFrame(() => seriesSettings.querySelector('.nwh-series-options')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    }
  }, { signal });

  monthlyDetails?.addEventListener('toggle', () => {
    if (monthlyDetails.open) {
      requestAnimationFrame(() => monthlyDetails.querySelector('.nwh-monthly-content')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    }
  }, { signal });

  const load = async ({ forceRefresh = false } = {}) => {
    if (signal?.aborted) return;
    // Cancel an in-progress load before starting another, so changing the range
    // or pressing Refresh can never create overlapping API request batches.
    activeLoadController?.abort();
    activeLoadController = new AbortController();
    const requestSignal = activeLoadController.signal;
    running = true;
    const version = ++reloadVersion;
    status.hidden = false;
    status.textContent = '口座情報を読み込み中…';
    manualStatus.hidden = true;
    charts.replaceChildren();
    summary.hidden = true;
    warning.hidden = true;
    tableBody.replaceChildren();
    rangeSelect.disabled = true;
    refreshButton.disabled = true;
    try {
      const accountResponse = await getWithBackoff('/budget/accounts', requestSignal);
      if (signal?.aborted || requestSignal.aborted || version !== reloadVersion) return;
      const accountData = accountResponse?.data;
      const accounts = Array.isArray(accountData?.accounts) ? accountData.accounts : [];
      const activeAccounts = accounts.filter((account) => !account.archived);
      if (!activeAccounts.length) throw new Error('有効な口座がありません。Budget → Accounts で口座を登録してください。');

      const today = localDateKey();
      const currentMonth = today.slice(0, 7);
      const rangeMonths = Number(rangeSelect.value) || 12;
      const rangeStartMonth = shiftMonth(currentMonth, -(rangeMonths - 1));
      // Include one preceding month solely to calculate the first visible month's delta.
      const loadStartMonth = shiftMonth(rangeStartMonth, -1);
      const months = monthsBetween(loadStartMonth, currentMonth);
      currentRangeStartMonth = rangeStartMonth;
      const rowsByMonth = new Map();
      for (let i = 0; i < months.length; i += 1) {
        const month = months[i];
        const entries = await fetchMonthEntries(month, currentMonth, requestSignal, monthCache, forceRefresh);
        if (signal?.aborted || requestSignal.aborted || version !== reloadVersion) return;
        rowsByMonth.set(month, entries);
        status.textContent = `取引履歴を集計中… ${i + 1} / ${months.length} か月（初回はゆっくり読み込みます）`;
      }
      if (signal?.aborted || requestSignal.aborted || version !== reloadVersion) return;

      currentAccounts = activeAccounts;
      currentRowsByMonth = rowsByMonth;
      currentMonths = months;
      currentToday = today;
      seriesSelection = readSeriesSelection(activeAccounts);
      populateManualSelectors(activeAccounts);
      renderSeriesOptions(seriesOptionsContainer, activeAccounts, seriesSelection, updateDisplay);
      updateDisplay();
    } catch (error) {
      if (signal?.aborted || requestSignal.aborted || version !== reloadVersion) return;
      status.hidden = false;
      status.textContent = `読み込みに失敗しました：${error?.message || '不明なエラー'}`;
      charts.replaceChildren();
    } finally {
      if (!signal?.aborted && !requestSignal.aborted && version === reloadVersion) {
        running = false;
        rangeSelect.disabled = false;
        refreshButton.disabled = false;
      }
    }
  };

  rangeSelect.addEventListener('change', () => {
    load();
  }, { signal });
  refreshButton.addEventListener('click', () => {
    clearMonthCache();
    for (const key of Object.keys(monthCache)) delete monthCache[key];
    load({ forceRefresh: true });
  }, { signal });
  signal?.addEventListener('abort', () => {
    activeLoadController?.abort();
    reloadVersion += 1;
  }, { once: true });
  load();
}
