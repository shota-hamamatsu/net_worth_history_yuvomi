import { api } from "/api.js";
// src/dom.ts
function el(tag, className, text) {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== void 0) node.textContent = text;
	return node;
}
function svg(tag, attributes, text) {
	const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
	for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
	if (text !== void 0) node.textContent = text;
	return node;
}
function button(text, className) {
	const node = el("button", className, text);
	node.type = "button";
	return node;
}
var YEN = new Intl.NumberFormat("ja-JP", {
	style: "currency",
	currency: "JPY",
	maximumFractionDigits: 0
});
var MAN = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 1 });
function yen(value) {
	return YEN.format(Math.round(value) || 0);
}
function signedYen(value) {
	const rounded = Math.round(value);
	return rounded > 0 ? `+${YEN.format(rounded)}` : yen(rounded);
}
function axisLabel(value) {
	if (Math.abs(value) < 1e4) return `${MAN.format(value)}円`;
	if (Math.abs(value) >= 1e8) return `${MAN.format(value / 1e8)}億円`;
	return `${MAN.format(value / 1e4)}万円`;
}
function trend(value) {
	const rounded = Math.round(value);
	return rounded > 0 ? "nwh-up" : rounded < 0 ? "nwh-down" : "";
}
function monthLabel(date) {
	return `${Number(date.slice(0, 4))}年${Number(date.slice(5, 7))}月`;
}
function dateLabel(date) {
	return `${monthLabel(date)}${Number(date.slice(8, 10))}日`;
}
// src/logic.ts
var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
var pad = (value) => String(value).padStart(2, "0");
var cents = (value) => Math.round(value * 100) / 100;
function dateKey(date) {
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
function todayKey(now = /* @__PURE__ */ new Date()) {
	return dateKey(now);
}
var monthOf = (date) => date.slice(0, 7);
function parts(key) {
	const [year = 0, month = 1, day = 1] = key.split("-").map(Number);
	return [
		year,
		month,
		day
	];
}
function shiftMonth(month, delta) {
	const [year, m] = parts(month);
	return dateKey(new Date(year, m - 1 + delta, 1)).slice(0, 7);
}
function shiftDate(date, delta) {
	const [year, month, day] = parts(date);
	return dateKey(new Date(year, month - 1, day + delta));
}
function monthEnd(month) {
	const [year, m] = parts(month);
	return dateKey(new Date(year, m, 0));
}
/** current から過去へ count か月分（新しい順）。 */
function recentMonths(current, count) {
	return Array.from({ length: count }, (_, i) => shiftMonth(current, -i));
}
function isValidDate(date) {
	return DATE_RE.test(date) && shiftDate(date, 0) === date;
}
/** 取引を1日・1口座ごとの増減にまとめる。未確定の取引は残高に入らないので除く。 */
function aggregate(entries) {
	const sums = /* @__PURE__ */ new Map();
	let hasUnlinked = false;
	for (const entry of entries) {
		if (entry.is_pending) continue;
		if (entry.account_id === null) {
			hasUnlinked = true;
			continue;
		}
		const key = `${entry.date}/${entry.account_id}`;
		const row = sums.get(key);
		if (row) row[2] = cents(row[2] + entry.amount);
		else sums.set(key, [
			entry.date,
			entry.account_id,
			entry.amount
		]);
	}
	return {
		rows: [...sums.values()],
		hasUnlinked
	};
}
/** 今月から途切れずに読み込めている月数。 */
function loadedMonths(months, today) {
	let count = 0;
	while (months.has(shiftMonth(monthOf(today), -count))) count += 1;
	return count;
}
/**
* 今日の残高から取引をさかのぼって引き、各日の終わりの残高を求める。
* dates は昇順。最も古い日付より後の月がすべて months にあること。
*/
function balancesAt(snapshot, dates) {
	const oldest = dates[0];
	if (oldest === void 0) return [];
	const { accounts, months, today } = snapshot;
	const rows = [];
	for (const [month, data] of months) {
		if (monthEnd(month) <= oldest) continue;
		for (const row of data.rows) if (row[0] <= today) rows.push(row);
	}
	rows.sort((a, b) => a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0);
	const running = new Map(accounts.map((account) => [account.id, account.balance]));
	const points = [];
	let next = 0;
	for (let i = dates.length - 1; i >= 0; i -= 1) {
		const date = dates[i];
		for (let row = rows[next]; row && row[0] > date; row = rows[next]) {
			const balance = running.get(row[1]);
			if (balance !== void 0) running.set(row[1], cents(balance - row[2]));
			next += 1;
		}
		const total = [...running.values()].reduce((sum, value) => sum + value, 0);
		points.push({
			date,
			balances: new Map(running),
			total: cents(total)
		});
	}
	return points.reverse();
}
/** 表示期間（月数。1は今月を日ごと）のグラフと表に使うデータ。 */
function buildView(snapshot, range) {
	const { months, today } = snapshot;
	const current = monthOf(today);
	const count = Math.min(range, loadedMonths(months, today));
	if (count < 1) return null;
	let firstEntryMonth = null;
	let firstLinkedMonth = null;
	const ids = new Set(snapshot.accounts.map((account) => account.id));
	for (const month of recentMonths(current, count)) {
		const data = months.get(month);
		const linked = data?.rows.some((row) => ids.has(row[1]) && row[0] <= today) ?? false;
		if (linked) firstLinkedMonth = month;
		if (linked || data?.hasUnlinked) firstEntryMonth = month;
	}
	const daily = range === 1;
	const dates = [];
	if (daily) for (let date = `${current}-01`; date <= today; date = shiftDate(date, 1)) dates.push(date);
	else {
		const start = shiftMonth(current, 1 - count);
		const first = firstEntryMonth && firstEntryMonth > start ? firstEntryMonth : start;
		for (let month = first; month < current; month = shiftMonth(month, 1)) dates.push(monthEnd(month));
		dates.push(today);
	}
	const [previous, ...points] = balancesAt(snapshot, [shiftDate(`${monthOf(dates[0])}-01`, -1), ...dates]);
	if (!previous) return null;
	return {
		daily,
		points,
		previous,
		firstEntryMonth,
		firstLinkedMonth
	};
}
/** グラフの線1本。id が null なら合計。 */
function valueOf(point, id) {
	return id === null ? point.total : point.balances.get(id) ?? 0;
}
/** 0を必ず含む、1・2・5×10^n 刻みの目盛り（昇順）。 */
function niceTicks(values, intervals) {
	const max = Math.max(0, ...values);
	const min = Math.min(0, ...values);
	const raw = Math.max((max - min) / intervals, 1);
	const base = 10 ** Math.floor(Math.log10(raw));
	const step = ([
		1,
		2,
		5,
		10
	].find((m) => m * base >= raw) ?? 10) * base;
	const first = Math.floor(min / step);
	const last = Math.max(Math.ceil(max / step), first + 1);
	return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}
/** 「1,250,000」「１２５００００円」「-5000」を整数にする。読めなければ null。 */
function parseYen(text) {
	const normalized = text.normalize("NFKC").replace(/[−‐ー]/g, "-").replace(/[,\s円¥\\]/g, "");
	if (!/^[+-]?\d{1,13}$/.test(normalized)) return null;
	return Number(normalized) || 0;
}
// src/chart.ts
var LINE_HEIGHT = 240;
var BAR_HEIGHT = 110;
var TOP = 12;
var HEIGHT = 428;
var MIN_LABEL_WIDTH = 46;
/**
* 目盛りと、縦軸の下端。わずかなマイナス（カード払いなど）のために目盛り1つ分の余白を
* 空けないよう、下端は目盛りではなく実際の最小値に合わせる。
*/
function axis(values, intervals) {
	const ticks = niceTicks(values, intervals);
	const lowest = Math.min(0, ...values);
	if (lowest === 0) return [ticks, 0];
	const min = Math.max(ticks[0] ?? 0, lowest - ((ticks.at(-1) ?? 0) - lowest) * .04);
	return [ticks.filter((tick) => tick >= min), min];
}
/** host にグラフを描く。幅が変わったら描き直すのは呼び出し側の役目。 */
function drawChart(host, view, series) {
	const { points, previous, daily } = view;
	const width = Math.max(host.clientWidth, 280);
	const values = points.flatMap((point) => series.map(({ id }) => valueOf(point, id)));
	const deltas = points.map((point, i) => point.total - (points[i - 1] ?? previous).total);
	const [lineTicks, lineMin] = axis(values, 5);
	const [barTicks, barMin] = axis(deltas, 3);
	const labels = [...lineTicks, ...barTicks].map(axisLabel);
	const left = Math.max(...labels.map((label) => label.length)) * 8 + 14;
	const band = (width - left - 12) / points.length;
	const x = (i) => left + band * (i + .5);
	const scale = (ticks, min, top, height) => {
		const max = ticks.at(-1) ?? 1;
		return (value) => top + (max - value) / (max - min) * height;
	};
	const lineY = scale(lineTicks, lineMin, TOP, LINE_HEIGHT);
	const barY = scale(barTicks, barMin, 292, BAR_HEIGHT);
	const chart = svg("svg", {
		class: "nwh-svg",
		width,
		height: HEIGHT,
		viewBox: `0 0 ${width} ${HEIGHT}`,
		role: "img",
		tabindex: 0,
		"aria-label": `資産推移と${daily ? "前日比" : "前月比"}のグラフ。左右の矢印キーで各時点の値を表示します。`
	});
	const grid = (ticks, y) => {
		for (const tick of ticks) chart.append(svg("line", {
			class: tick === 0 ? "nwh-zero" : "nwh-grid",
			x1: left,
			x2: width - 12,
			y1: y(tick),
			y2: y(tick)
		}), svg("text", {
			class: "nwh-axis",
			x: left - 8,
			y: y(tick) + 4,
			"text-anchor": "end"
		}, axisLabel(tick)));
	};
	grid(lineTicks, lineY);
	grid(barTicks, barY);
	chart.append(svg("text", {
		class: "nwh-axis nwh-axis--title",
		x: left,
		y: 278
	}, `世帯総資産の${daily ? "前日比" : "前月比"}`));
	const every = Math.max(1, Math.ceil(MIN_LABEL_WIDTH / band));
	points.forEach(({ date }, i) => {
		if ((points.length - 1 - i) % every !== 0) return;
		const text = daily ? `${Number(date.slice(5, 7))}/${Number(date.slice(8))}` : `${date.slice(2, 4)}/${Number(date.slice(5, 7))}`;
		chart.append(svg("text", {
			class: "nwh-axis",
			x: x(i),
			y: 422,
			"text-anchor": "middle"
		}, text));
	});
	const barWidth = Math.min(24, Math.max(1, band - 2));
	deltas.forEach((delta, i) => {
		if (Math.round(delta) === 0) return;
		const height = Math.max(1, Math.abs(barY(delta) - barY(0)));
		chart.append(svg("rect", {
			class: `nwh-bar ${trend(delta)}`,
			x: x(i) - barWidth / 2,
			y: delta > 0 ? barY(0) - height : barY(0),
			width: barWidth,
			height,
			rx: Math.min(2, barWidth / 2)
		}));
	});
	const crosshair = svg("line", {
		class: "nwh-crosshair",
		y1: TOP,
		y2: 402,
		visibility: "hidden"
	});
	chart.append(crosshair);
	const ordered = [...series].reverse();
	const dots = ordered.map(({ id, className }) => {
		const path = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${lineY(valueOf(p, id)).toFixed(1)}`).join("");
		chart.append(svg("path", {
			class: `nwh-line ${className}`,
			d: path
		}));
		const dot = svg("circle", {
			class: `nwh-dot ${className}`,
			r: 4
		});
		chart.append(dot);
		return dot;
	});
	const tooltip = el("div", "nwh-tooltip");
	tooltip.hidden = true;
	tooltip.setAttribute("role", "status");
	const last = points.length - 1;
	const placeDots = (i) => {
		const point = points[i];
		if (!point) return;
		ordered.forEach(({ id }, n) => {
			dots[n]?.setAttribute("cx", String(x(i)));
			dots[n]?.setAttribute("cy", String(lineY(valueOf(point, id))));
		});
	};
	let active = -1;
	const show = (i) => {
		const point = points[i];
		if (!point || i === active) return;
		active = i;
		placeDots(i);
		crosshair.setAttribute("x1", String(x(i)));
		crosshair.setAttribute("x2", String(x(i)));
		crosshair.setAttribute("visibility", "visible");
		const before = points[i - 1] ?? previous;
		tooltip.replaceChildren(el("strong", void 0, daily ? dateLabel(point.date) : monthLabel(point.date)));
		for (const { id, name, className } of series) {
			const value = valueOf(point, id);
			const delta = value - valueOf(before, id);
			const row = el("div", "nwh-tooltip__row");
			row.append(el("i", `nwh-key ${className}`), el("span", "nwh-tooltip__name", name), el("span", "nwh-num", yen(value)), el("span", `nwh-num ${trend(delta)}`, signedYen(delta)));
			tooltip.append(row);
		}
		tooltip.hidden = false;
		const space = 14;
		const right = x(i) + space;
		const flipped = x(i) - space - tooltip.offsetWidth;
		const start = right + tooltip.offsetWidth <= width ? right : Math.max(0, flipped);
		tooltip.style.left = `${start}px`;
	};
	const hide = () => {
		active = -1;
		tooltip.hidden = true;
		crosshair.setAttribute("visibility", "hidden");
		placeDots(last);
	};
	placeDots(last);
	const fromPointer = (event) => {
		const offset = event.clientX - chart.getBoundingClientRect().left - left;
		show(Math.min(last, Math.max(0, Math.floor(offset / band))));
	};
	chart.addEventListener("pointermove", fromPointer);
	chart.addEventListener("pointerdown", fromPointer);
	chart.addEventListener("pointerleave", (event) => {
		if (event.pointerType === "mouse") hide();
	});
	chart.addEventListener("blur", hide);
	chart.addEventListener("keydown", (event) => {
		const from = active < 0 ? last : active;
		const next = {
			ArrowLeft: from - 1,
			ArrowRight: from + 1,
			Home: 0,
			End: last
		}[event.key];
		if (event.key === "Escape") hide();
		if (next === void 0) return;
		event.preventDefault();
		show(Math.min(last, Math.max(0, active < 0 ? last : next)));
	});
	host.replaceChildren(chart, tooltip);
}
// src/loader.ts
var CACHE_KEY = "yuvomi-net-worth-history.cache.v2";
var OLD_CACHE_KEY = "yuvomi-net-worth-history.month-cache.v1";
var CONCURRENCY = 6;
var RETRY_MS = [
	2e3,
	5e3,
	1e4,
	2e4
];
var MAX_AGE_MS = 6048e5;
var FRESH_MONTHS = 2;
var isObject = (value) => typeof value === "object" && value !== null;
var flag = (value) => value === true || Number(value) === 1;
var idOrNull = (value) => value === null || value === void 0 || value === "" ? null : Number(value);
function dataOf(response) {
	return isObject(response) ? response["data"] : void 0;
}
function parseAccounts(response) {
	const data = dataOf(response);
	const list = isObject(data) ? data["accounts"] : void 0;
	if (!Array.isArray(list)) throw new Error("口座情報を読み取れませんでした。");
	return list.filter(isObject).flatMap((item) => {
		if (flag(item["archived"])) return [];
		const id = Number(item["id"]);
		const balance = Number(item["current_balance"]);
		if (!Number.isFinite(id) || !Number.isFinite(balance)) throw new Error("口座の現在残高を読み取れませんでした。");
		const currency = typeof item["currency"] === "string" ? item["currency"] : null;
		return [{
			id,
			name: String(item["name"] || `口座 ${id}`),
			balance,
			currency
		}];
	});
}
function parseEntries(response) {
	const list = dataOf(response);
	if (!Array.isArray(list)) throw new Error("取引を読み取れませんでした。");
	return list.filter(isObject).flatMap((item) => {
		const amount = Number(item["amount"]);
		const date = item["date"];
		if (typeof date !== "string" || !Number.isFinite(amount)) return [];
		return [{
			id: Number(item["id"]),
			title: typeof item["title"] === "string" ? item["title"] : null,
			date,
			amount,
			account_id: idOrNull(item["account_id"]),
			is_pending: flag(item["is_pending"]),
			is_recurring: flag(item["is_recurring"]),
			recurrence_parent_id: idOrNull(item["recurrence_parent_id"]),
			transfer_entry_id: idOrNull(item["transfer_entry_id"])
		}];
	});
}
function wait(ms, signal) {
	return new Promise((resolve, reject) => {
		const stop = () => {
			clearTimeout(timer);
			reject(signal.reason);
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", stop);
			resolve();
		}, ms);
		if (signal.aborted) stop();
		else signal.addEventListener("abort", stop, { once: true });
	});
}
/** 429（アクセス過多）のときだけ、間隔を空けて再試行する。 */
async function getWithRetry(api, path, signal) {
	for (let attempt = 0;; attempt += 1) {
		signal.throwIfAborted();
		try {
			return await api.get(path, { signal });
		} catch (error) {
			const delay = RETRY_MS[attempt];
			const status = isObject(error) ? Number(error["status"]) : 0;
			if (signal.aborted || status !== 429 || delay === void 0) throw error;
			const retryAfter = isObject(error) ? Number(error["retryAfter"]) * 1e3 : 0;
			await wait(Math.min(Math.max(delay, retryAfter || 0), 6e4), signal);
		}
	}
}
async function runPool(items, task) {
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const item = items[next];
			next += 1;
			await task(item);
		}
	};
	await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
}
function readCache(store, user) {
	try {
		store?.removeItem(OLD_CACHE_KEY);
		const cache = JSON.parse(store?.getItem("yuvomi-net-worth-history.cache.v2") ?? "null");
		if (!cache || cache.user !== user || !Array.isArray(cache.accounts)) return null;
		if (!isObject(cache.months) || !isObject(cache.anchor?.balances)) return null;
		return cache;
	} catch {
		return null;
	}
}
function createLoader(api, user, store, now = () => /* @__PURE__ */ new Date()) {
	const initial = readCache(store, user);
	const months = new Map(Object.entries(initial?.months ?? {}));
	let anchor = initial?.anchor ?? null;
	let personal = initial?.personal ?? null;
	const fetchAccounts = async (signal) => parseAccounts(await getWithRetry(api, "/budget/accounts", signal));
	/** 個人別家計簿モードか。共有モードでは scope を変えても結果が同じなので1回で済む。 */
	const fetchPersonal = async (signal) => {
		try {
			const data = dataOf(await getWithRetry(api, "/preferences", signal));
			return !(isObject(data) && data["budget_mode"] === "shared");
		} catch (error) {
			if (signal.aborted) throw error;
			return true;
		}
	};
	const fetchEntries = async (month, signal) => {
		const scopes = personal === false ? ["household"] : ["mine", "household"];
		const lists = await Promise.all(scopes.map(async (scope) => parseEntries(await getWithRetry(api, `/budget?month=${month}&scope=${scope}`, signal))));
		return [...new Map(lists.flat().map((entry) => [entry.id, entry])).values()];
	};
	const updateMode = async (signal) => {
		const next = await fetchPersonal(signal);
		if (personal !== null && personal !== next) months.clear();
		personal = next;
	};
	/** 保存しておいた残高と、今の残高から逆算した残高が一致するか。 */
	const anchorHolds = (accounts, today) => {
		if (!anchor) return false;
		const { date, balances } = anchor;
		if (shiftMonth(monthOf(today), 1 - loadedMonths(months, today)) > shiftMonth(monthOf(date), 1)) return false;
		if (Object.keys(balances).length !== accounts.length) return false;
		const [point] = balancesAt({
			accounts,
			months,
			today
		}, [date]);
		return accounts.every(({ id }) => {
			const saved = balances[id];
			return saved !== void 0 && Math.abs((point?.balances.get(id) ?? 0) - saved) < .005;
		});
	};
	const save = (accounts, today) => {
		const date = monthEnd(shiftMonth(monthOf(today), -2));
		const [point] = balancesAt({
			accounts,
			months,
			today
		}, [date]);
		anchor = {
			date,
			balances: Object.fromEntries(point?.balances ?? [])
		};
		const cache = {
			user,
			personal: personal !== false,
			today,
			accounts,
			months: Object.fromEntries(months),
			anchor
		};
		try {
			store?.setItem(CACHE_KEY, JSON.stringify(cache));
		} catch {}
	};
	return {
		cached: () => initial ? {
			accounts: initial.accounts,
			months,
			today: initial.today
		} : null,
		async load({ range, force = false, signal, onProgress }) {
			const today = todayKey(now());
			const wanted = recentMonths(monthOf(today), Math.max(range, FRESH_MONTHS));
			const recent = wanted.slice(0, FRESH_MONTHS);
			let [accounts] = await Promise.all([fetchAccounts(signal), updateMode(signal)]);
			if (!accounts.length) return {
				accounts,
				months,
				today
			};
			const fetched = /* @__PURE__ */ new Set();
			const fetchMonths = async (list) => {
				const total = fetched.size + list.length;
				await runPool(list, async (month) => {
					const data = aggregate(await fetchEntries(month, signal));
					signal.throwIfAborted();
					months.set(month, {
						...data,
						at: now().getTime()
					});
					fetched.add(month);
					if (recent.every((item) => fetched.has(item))) onProgress?.({
						accounts,
						months,
						today
					}, fetched.size, total);
				});
			};
			const isStale = (month) => {
				const cachedMonth = months.get(month);
				return !cachedMonth || now().getTime() - cachedMonth.at > MAX_AGE_MS;
			};
			await fetchMonths(wanted.filter((month) => force || recent.includes(month) || isStale(month)));
			accounts = await fetchAccounts(signal);
			if (!anchorHolds(accounts, today)) {
				for (const month of [...months.keys()]) if (!wanted.includes(month)) months.delete(month);
				const rest = wanted.filter((month) => !fetched.has(month));
				if (rest.length) {
					await fetchMonths(rest);
					accounts = await fetchAccounts(signal);
				}
			}
			signal.throwIfAborted();
			save(accounts, today);
			return {
				accounts,
				months,
				today
			};
		},
		async fetchFresh(list, signal) {
			if (personal === null) await updateMode(signal);
			const entries = [];
			await runPool(list, async (month) => {
				entries.push(...await fetchEntries(month, signal));
			});
			return {
				accounts: await fetchAccounts(signal),
				entries
			};
		}
	};
}
// src/adjust.ts
/** この名前の取引を「前回の調整」とみなす。v1 で登録した分も更新できるよう変更しない。 */
var ADJUSTMENT_TITLE = "資産推移モジュールによる残高調整";
function validateRequest(request) {
	const { date, today } = request;
	if (!isValidDate(date)) return "日付を入力してください。";
	if (date > today) return "未来の日付は指定できません。";
	if (monthOf(date) < shiftMonth(monthOf(today), -119)) return "日付は過去10年以内で指定してください。";
	return null;
}
/** entries には request.date の月から今月までの全取引が必要。 */
function planAdjustment(account, entries, request) {
	const { date, target, today } = request;
	const own = entries.filter((entry) => entry.account_id === account.id && !entry.is_pending);
	const later = own.filter((entry) => entry.date > date && entry.date <= today).reduce((sum, entry) => sum + entry.amount, 0);
	const ledger = Math.round((account.balance - later) * 100) / 100;
	const correction = Math.round(target - ledger);
	const existing = own.filter((entry) => entry.date === date && entry.title === "資産推移モジュールによる残高調整" && !entry.is_recurring && entry.recurrence_parent_id === null && entry.transfer_entry_id === null);
	if (existing.length > 1) throw new Error("同じ口座・日付の残高調整が複数あります。二重計上を防ぐため中止しました。家計簿で重複を確認してください。");
	const old = existing[0];
	const previousAmount = old?.amount ?? 0;
	const amount = Math.round((previousAmount + correction) * 100) / 100;
	const base = {
		ledger,
		correction,
		previousAmount,
		amount,
		entryId: old?.id ?? null
	};
	if (correction === 0) return {
		...base,
		action: "none"
	};
	if (!old) return {
		...base,
		action: "create"
	};
	return {
		...base,
		action: Math.abs(amount) < .005 ? "delete" : "update"
	};
}
function samePlan(a, b) {
	return a.action === b.action && a.entryId === b.entryId && a.amount === b.amount;
}
async function preparePlan(loader, request, signal) {
	const months = [];
	for (const month of recentMonths(monthOf(request.today), 120)) {
		if (month < monthOf(request.date)) break;
		months.push(month);
	}
	const { accounts, entries } = await loader.fetchFresh(months, signal);
	const account = accounts.find((item) => item.id === request.accountId);
	if (!account) throw new Error("選択した口座が見つかりません。");
	return planAdjustment(account, entries, request);
}
/** 収入・支出それぞれの先頭のカテゴリ（yuvomi の既定と同じ選び方）。 */
async function defaultCategory(api, amount, signal) {
	const type = amount < 0 ? "expense" : "income";
	const [first] = ((await getWithRetry(api, "/budget/categories", signal))?.data ?? []).filter((item) => item.type === type && typeof item.key === "string").sort((a, b) => Number(a.sort_order) - Number(b.sort_order));
	if (!first) throw new Error(`${type === "income" ? "収入" : "支出"}カテゴリがありません。`);
	return {
		key: String(first.key),
		name: String(first.label || first.name || first.key)
	};
}
/** 登録・更新する取引のカテゴリを選び直す必要があるか。符号が同じ更新なら元のまま残す。 */
function needsCategory(plan) {
	if (plan.action === "create") return true;
	return plan.action === "update" && plan.amount < 0 !== plan.previousAmount < 0;
}
async function applyPlan(api, plan, request, category, idempotencyKey) {
	if (plan.action === "delete") await api.delete(`/budget/${plan.entryId}`);
	else if (plan.action === "update") await api.put(`/budget/${plan.entryId}`, {
		amount: plan.amount,
		...category ? {
			category: category.key,
			subcategory: ""
		} : {}
	});
	else if (plan.action === "create") await api.post("/budget", {
		title: ADJUSTMENT_TITLE,
		amount: plan.amount,
		category: category?.key,
		subcategory: "",
		date: request.date,
		account_id: request.accountId,
		is_recurring: false,
		visibility: "shared"
	}, { headers: { "Idempotency-Key": idempotencyKey } });
}
// src/dialog.ts
function newKey() {
	const bytes = crypto.getRandomValues(/* @__PURE__ */ new Uint8Array(16));
	return `nwh-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
function field(text, control) {
	const label = el("label", void 0, text);
	label.append(control);
	return label;
}
function describe(plan, request, category) {
	const type = plan.amount < 0 ? "支出" : "収入";
	const into = category ? `（カテゴリ: ${category.name}）` : "";
	switch (plan.action) {
		case "none": return "帳簿の残高と一致しています。登録するものはありません。";
		case "create": return `${dateLabel(request.date)}の${type}${into}として${yen(Math.abs(plan.amount))}を登録します。収入・支出の統計にも含まれます。`;
		case "update": return `この日の登録済みの調整を ${signedYen(plan.previousAmount)} から ${signedYen(plan.amount)} に変更します${into}。`;
		case "delete": return `この日の登録済みの調整（${signedYen(plan.previousAmount)}）が不要になるため、削除します。`;
	}
}
function openAdjustDialog(options) {
	const { api, loader, accounts, host, signal, onSaved } = options;
	const controller = new AbortController();
	const active = AbortSignal.any([signal, controller.signal]);
	const today = todayKey();
	const dialog = el("dialog", "nwh-dialog");
	const form = el("form");
	form.noValidate = true;
	const title = el("h2", void 0, "残高を記録");
	title.id = "nwh-dialog-title";
	dialog.setAttribute("aria-labelledby", title.id);
	const account = el("select");
	for (const item of accounts) {
		const option = el("option", void 0, item.name);
		option.value = String(item.id);
		account.append(option);
	}
	const date = el("input");
	date.type = "date";
	date.value = today;
	date.max = today;
	date.min = `${shiftMonth(monthOf(today), -119)}-01`;
	const amount = el("input");
	amount.type = "text";
	amount.inputMode = "numeric";
	amount.autocomplete = "off";
	amount.placeholder = "例: 1,250,000";
	const fields = el("fieldset", "nwh-fields");
	fields.append(field("口座", account), field("日付", date), field("その日の残高（円）", amount));
	const review = el("div", "nwh-review");
	review.hidden = true;
	const message = el("p", "nwh-dialog__message");
	message.setAttribute("role", "status");
	const cancel = button("キャンセル", "nwh-button");
	const submit = button("差額を確認", "nwh-button nwh-button--primary");
	submit.type = "submit";
	const actions = el("div", "nwh-dialog__actions");
	actions.append(cancel, submit);
	form.append(title, el("p", "nwh-note", "通帳などの残高を入れると、帳簿との差額を取引として登録します。"), fields, review, message, actions);
	dialog.append(form);
	let pending = null;
	let writing = false;
	const setMessage = (text, isError = false) => {
		message.textContent = text;
		message.classList.toggle("nwh-error", isError);
	};
	const setBusy = (busy) => {
		submit.disabled = busy;
		fields.disabled = busy || pending !== null;
	};
	const showInput = () => {
		pending = null;
		review.hidden = true;
		cancel.textContent = "キャンセル";
		submit.textContent = "差額を確認";
		submit.hidden = false;
		setBusy(false);
	};
	const showReview = (request, plan, category) => {
		pending = {
			request,
			plan,
			category,
			key: newKey()
		};
		const list = el("dl");
		for (const [name, value] of [
			["帳簿の残高", yen(plan.ledger)],
			["入力した残高", yen(request.target)],
			["差額", signedYen(plan.correction)]
		]) list.append(el("dt", void 0, name), el("dd", "nwh-num", value));
		review.replaceChildren(list, el("p", void 0, describe(plan, request, category)));
		review.hidden = false;
		cancel.textContent = "戻る";
		submit.textContent = "登録する";
		submit.hidden = plan.action === "none";
		setBusy(false);
	};
	const readRequest = () => {
		const target = parseYen(amount.value);
		if (target === null) return "残高を整数で入力してください。";
		const request = {
			accountId: Number(account.value),
			date: date.value,
			target,
			today: todayKey()
		};
		return validateRequest(request) ?? request;
	};
	const prepare = async (request) => {
		const plan = await preparePlan(loader, request, active);
		return [plan, needsCategory(plan) ? await defaultCategory(api, plan.amount, active) : null];
	};
	const onSubmit = async () => {
		const current = pending;
		const request = current?.request ?? readRequest();
		if (typeof request === "string") {
			setMessage(request, true);
			return;
		}
		setBusy(true);
		setMessage("最新の取引を確認しています…");
		try {
			const [plan, category] = await prepare(request);
			active.throwIfAborted();
			if (!current) {
				showReview(request, plan, category);
				setMessage("");
				return;
			}
			if (!samePlan(plan, current.plan)) {
				showReview(request, plan, category);
				setMessage("確認中に取引が変わったため、差額を計算し直しました。", true);
				return;
			}
			setMessage("登録しています…");
			writing = true;
			await applyPlan(api, plan, request, category, current.key);
			writing = false;
			const name = accounts.find((item) => item.id === request.accountId)?.name ?? "";
			onSaved(`${dateLabel(request.date)}の「${name}」を${yen(request.target)}に合わせました。`);
			dialog.close();
		} catch (error) {
			writing = false;
			if (active.aborted) return;
			setBusy(false);
			setMessage(error instanceof Error ? error.message : "不明なエラーです。", true);
		}
	};
	form.addEventListener("submit", (event) => {
		event.preventDefault();
		if (!submit.disabled) onSubmit();
	});
	cancel.addEventListener("click", () => {
		if (writing) return;
		setMessage("");
		if (pending) showInput();
		else dialog.close();
	});
	dialog.addEventListener("cancel", (event) => {
		if (writing) event.preventDefault();
	});
	dialog.addEventListener("close", () => {
		controller.abort();
		dialog.remove();
	});
	signal.addEventListener("abort", () => dialog.close(), { signal: controller.signal });
	host.append(dialog);
	dialog.showModal();
	amount.focus();
}
// src/index.ts
var RANGES = [
	[1, "今月"],
	[6, "6か月"],
	[12, "1年"],
	[24, "2年"],
	[36, "3年"],
	[60, "5年"],
	[120, "10年"]
];
var RANGE_KEY = "yuvomi-net-worth-history.range.v1";
var SERIES_KEY = "yuvomi-net-worth-history.visible-series.v2";
var COLORS = 7;
function storage() {
	try {
		return window.localStorage;
	} catch {
		return null;
	}
}
function write(key, value) {
	try {
		storage()?.setItem(key, value);
	} catch {}
}
function readVisible() {
	try {
		const saved = JSON.parse(storage()?.getItem(SERIES_KEY) ?? "{}");
		return {
			total: saved.total !== false,
			accounts: { ...saved.accounts }
		};
	} catch {
		return {
			total: true,
			accounts: {}
		};
	}
}
function readRange() {
	const saved = Number(storage()?.getItem(RANGE_KEY));
	return RANGES.some(([months]) => months === saved) ? saved : 12;
}
var colorOf = (index) => index < COLORS ? `nwh-c-${index + 1}` : "nwh-c-rest";
function render(container, context = {}) {
	const signal = context.signal ?? new AbortController().signal;
	const loader = createLoader(api, String(context.user?.id ?? ""), storage());
	const visible = readVisible();
	let range = readRange();
	let snapshot = null;
	let view = null;
	let loading = null;
	const toolbar = el("div", "page-toolbar");
	toolbar.append(el("h1", "page-toolbar__title", "資産推移"));
	const body = el("div", "app-page__body");
	const root = el("section", "page-section nwh");
	body.append(root);
	const hero = el("div", "nwh-hero");
	const heroText = el("div");
	const total = el("p", "nwh-hero__value", "—");
	const change = el("p", "nwh-hero__change");
	heroText.append(el("p", "nwh-note", "世帯総資産（現在）"), total, change);
	const record = button("残高を記録", "nwh-button nwh-button--primary");
	record.disabled = true;
	const reload = button("再読み込み", "nwh-button");
	const actions = el("div", "nwh-actions");
	actions.append(record, reload);
	hero.append(heroText, actions);
	const ranges = el("div", "nwh-ranges");
	ranges.setAttribute("role", "group");
	ranges.setAttribute("aria-label", "表示期間");
	const rangeButtons = RANGES.map(([months, label]) => {
		const node = button(label, "nwh-range");
		node.setAttribute("aria-pressed", String(months === range));
		node.addEventListener("click", () => {
			if (months === range) return;
			range = months;
			write(RANGE_KEY, String(range));
			rangeButtons.forEach((other) => other.setAttribute("aria-pressed", String(other === node)));
			redraw();
			load();
		});
		return node;
	});
	ranges.append(...rangeButtons);
	const status = el("p", "nwh-status");
	status.setAttribute("role", "status");
	const notice = el("p", "nwh-notice");
	notice.setAttribute("role", "status");
	notice.hidden = true;
	const chart = el("div", "nwh-chart");
	const cards = el("div", "nwh-cards");
	cards.setAttribute("role", "group");
	cards.setAttribute("aria-label", "グラフに表示する項目");
	const warning = el("p", "nwh-notice nwh-notice--warning");
	warning.hidden = true;
	const details = el("details", "nwh-details");
	const summary = el("summary");
	const tableHost = el("div", "nwh-table-wrap");
	details.append(summary, tableHost);
	root.append(hero, notice, ranges, status, chart, cards, warning, details);
	container.replaceChildren(toolbar, body);
	const isVisible = (account) => visible.accounts[account.id] !== false;
	const drawLines = () => {
		if (!snapshot || !view) return;
		const series = snapshot.accounts.flatMap((account, i) => isVisible(account) ? [{
			id: account.id,
			name: account.name,
			className: colorOf(i)
		}] : []);
		if (visible.total) series.unshift({
			id: null,
			name: "世帯総資産",
			className: "nwh-c-total"
		});
		if (series.length) drawChart(chart, view, series);
		else chart.replaceChildren(el("p", "nwh-empty", "下の項目を押すとグラフに表示されます。"));
	};
	const card = (name, balance, color, pressed, toggle) => {
		const node = button("", "nwh-card");
		node.setAttribute("aria-pressed", String(pressed));
		const label = el("span", "nwh-card__name");
		label.append(el("i", `nwh-key ${color}`), name);
		node.append(label, el("span", "nwh-num", yen(balance)));
		node.addEventListener("click", () => {
			toggle();
			node.setAttribute("aria-pressed", String(node.getAttribute("aria-pressed") !== "true"));
			write(SERIES_KEY, JSON.stringify(visible));
			drawLines();
		});
		return node;
	};
	const drawCards = (accounts, sum) => {
		cards.replaceChildren(card("世帯総資産", sum, "nwh-c-total", visible.total, () => {
			visible.total = !visible.total;
		}), ...accounts.map((account, i) => card(account.name, account.balance, colorOf(i), isVisible(account), () => {
			visible.accounts[account.id] = !isVisible(account);
		})));
	};
	const drawTable = () => {
		if (!details.open || !snapshot || !view) return;
		const { accounts, today } = snapshot;
		const { points, previous, daily } = view;
		const table = el("table", "nwh-table");
		const head = table.createTHead().insertRow();
		const titles = [
			daily ? "日付" : "月",
			"世帯総資産",
			daily ? "前日比" : "前月比"
		];
		for (const text of [...titles, ...accounts.map((account) => account.name)]) {
			const cell = el("th", void 0, text);
			cell.scope = "col";
			head.append(cell);
		}
		const rows = table.createTBody();
		for (let i = points.length - 1; i >= 0; i -= 1) {
			const point = points[i];
			if (!point) continue;
			const delta = point.total - (points[i - 1] ?? previous).total;
			const label = daily ? dateLabel(point.date) : monthLabel(point.date);
			const row = rows.insertRow();
			const heading = el("th", void 0, point.date === today ? `${label}（現在）` : label);
			heading.scope = "row";
			row.append(heading, el("td", void 0, yen(point.total)), el("td", trend(delta), signedYen(delta)), ...accounts.map(({ id }) => el("td", void 0, yen(point.balances.get(id) ?? 0))));
		}
		tableHost.replaceChildren(table);
	};
	const drawWarning = (accounts, current) => {
		const messages = [];
		const { firstEntryMonth, firstLinkedMonth } = current;
		if (firstEntryMonth && (!firstLinkedMonth || firstEntryMonth < firstLinkedMonth)) {
			const until = firstLinkedMonth ? `${monthLabel(firstLinkedMonth)}より前` : "この期間";
			messages.push(`${until}の取引には口座が設定されていないため、残高の増減に反映されていません。家計簿で取引の「口座」を設定すると反映されます。`);
		}
		if ([...new Set(accounts.map((account) => account.currency ?? "JPY"))].some((currency) => currency !== "JPY")) messages.push("円以外の口座があります。為替換算はせず、数値をそのまま円として合計しています。");
		warning.textContent = messages.join("\n");
		warning.hidden = messages.length === 0;
	};
	const redraw = () => {
		view = snapshot && buildView(snapshot, range);
		if (!snapshot || !view) return;
		const { accounts } = snapshot;
		const now = view.points.at(-1)?.total ?? 0;
		const diff = now - view.previous.total;
		total.textContent = yen(now);
		change.replaceChildren(el("strong", trend(diff), signedYen(diff)), `（${dateLabel(view.previous.date)}から）`);
		summary.textContent = view.daily ? "日ごとの金額を表で見る" : "月ごとの金額を表で見る";
		record.disabled = false;
		root.classList.add("nwh--ready");
		drawCards(accounts, now);
		drawLines();
		drawTable();
		drawWarning(accounts, view);
	};
	const load = async (force = false) => {
		loading?.abort();
		const controller = new AbortController();
		loading = controller;
		const active = AbortSignal.any([signal, controller.signal]);
		let frame = 0;
		status.classList.remove("nwh-error");
		status.textContent = snapshot ? "最新の内容を確認しています…" : "読み込んでいます…";
		try {
			const result = await loader.load({
				range,
				force,
				signal: active,
				onProgress(partial, done, count) {
					if (active.aborted) return;
					if (done < count) status.textContent = `読み込んでいます… ${done} / ${count} か月`;
					snapshot = partial;
					frame ||= requestAnimationFrame(() => {
						frame = 0;
						if (!active.aborted) redraw();
					});
				}
			});
			cancelAnimationFrame(frame);
			snapshot = result;
			status.textContent = "";
			if (result.accounts.length) redraw();
			else {
				root.classList.remove("nwh--ready");
				status.textContent = "口座がありません。家計簿の「口座」で登録してください。";
			}
		} catch (error) {
			if (active.aborted) return;
			const reason = error instanceof Error ? error.message : "不明なエラー";
			status.classList.add("nwh-error");
			status.textContent = `読み込めませんでした: ${reason}${snapshot ? "（前回までの内容を表示しています）" : ""}`;
		}
	};
	reload.addEventListener("click", () => {
		notice.hidden = true;
		load(true);
	});
	record.addEventListener("click", () => {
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
				load();
			}
		});
	});
	details.addEventListener("toggle", drawTable);
	let width = 0;
	const observer = new ResizeObserver(() => {
		if (chart.clientWidth === width) return;
		width = chart.clientWidth;
		drawLines();
	});
	observer.observe(chart);
	signal.addEventListener("abort", () => observer.disconnect(), { once: true });
	snapshot = loader.cached();
	redraw();
	load();
}
export { render };
