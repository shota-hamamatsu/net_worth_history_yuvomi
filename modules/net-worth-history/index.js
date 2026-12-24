import { api } from "/api.js";
import * as i18n from "/i18n.js";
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
function trend(value) {
	const rounded = Math.round(value);
	return rounded > 0 ? "nwh-up" : rounded < 0 ? "nwh-down" : "";
}
// src/keys.ts
/** An error that is translated when shown on the page. */
var ModuleError = class extends Error {
	key;
	constructor(key) {
		super(key);
		this.key = key;
	}
};
// src/i18n.ts
function tr(key, params) {
	return i18n.t(`extensions.net-worth-history.${key}`, params);
}
function errorText(error) {
	if (error instanceof ModuleError) return tr(error.key);
	return error instanceof Error && error.message ? error.message : tr("error.unknown");
}
function valid(tag) {
	try {
		return Intl.getCanonicalLocales(tag || "en")[0] ?? "en";
	} catch {
		return "en";
	}
}
var language = () => valid(i18n.getLocale?.() || document.documentElement.lang);
var region = () => valid(i18n.getFormatLocale?.() || language());
var formats = /* @__PURE__ */ new Map();
function cached(locale, options, create) {
	const key = locale + JSON.stringify(options);
	const found = formats.get(key) ?? create();
	formats.set(key, found);
	return found;
}
function number(value, options, locale = region()) {
	return cached(locale, options, () => new Intl.NumberFormat(locale, options)).format(value).replace("JP¥", "¥");
}
function day(date, options) {
	const locale = language();
	const all = {
		...options,
		calendar: "gregory",
		timeZone: "UTC"
	};
	return cached(locale, all, () => new Intl.DateTimeFormat(locale, all)).format(/* @__PURE__ */ new Date(`${date}T00:00:00Z`));
}
var YEN = {
	style: "currency",
	currency: "JPY",
	currencyDisplay: "narrowSymbol",
	maximumFractionDigits: 0
};
var yen = (value) => number(Math.round(value) || 0, YEN);
var signedYen = (value) => number(Math.round(value) || 0, {
	...YEN,
	signDisplay: "exceptZero"
});
var plainNumber = (value) => number(value, {});
var axisLabel = (value) => number(value, {
	...YEN,
	notation: "compact",
	maximumFractionDigits: 1
});
/** "6 months", "1 year", and so on. */
function period(months) {
	const [value, unit] = months < 12 ? [months, "month"] : [months / 12, "year"];
	return number(value, {
		style: "unit",
		unit,
		unitDisplay: "short"
	}, language());
}
var monthLabel = (date) => day(date, {
	year: "numeric",
	month: "long"
});
var dateLabel = (date) => day(date, { dateStyle: "long" });
/** The chart always runs left to right, so remove the direction control characters found in Arabic dates. */
var plain = (text) => text.replace(/[\u200e\u200f\u061c]/g, "");
var shortMonth = (date) => plain(day(date, {
	year: "2-digit",
	month: "numeric"
}));
var shortDay = (date) => plain(day(date, {
	month: "numeric",
	day: "numeric"
}));
// src/logic.ts
var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
var pad = (value) => String(value).padStart(2, "0");
/** Removes the error that comes from adding and subtracting decimals. */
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
/** count months going back from current (newest first). */
function recentMonths(current, count) {
	return Array.from({ length: count }, (_, i) => shiftMonth(current, -i));
}
function isValidDate(date) {
	return DATE_RE.test(date) && shiftDate(date, 0) === date;
}
/** Groups transactions into changes per day and account. Unconfirmed transactions are excluded because they do not count toward balances. */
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
/** The number of months loaded without a gap, counting back from this month. */
function loadedMonths(months, today) {
	let count = 0;
	while (months.has(shiftMonth(monthOf(today), -count))) count += 1;
	return count;
}
/**
* Subtracts transactions backward from today's balance to get the balance at the end of each day.
* dates is in ascending order. months must contain every month after the oldest date.
*/
function balancesAt(snapshot, dates) {
	const { accounts, months, today } = snapshot;
	const rows = [...months.values()].flatMap((data) => data.rows).filter((row) => row[0] <= today).sort((a, b) => a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0);
	const running = new Map(accounts.map((account) => [account.id, account.balance]));
	const points = [];
	let next = 0;
	for (const date of [...dates].reverse()) {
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
/** Data for the chart and table over the displayed period (in months; 1 is this month by day). */
function buildView(snapshot, range) {
	const { accounts, months, today } = snapshot;
	const current = monthOf(today);
	const count = Math.min(range, loadedMonths(months, today));
	if (count < 1) return null;
	let firstEntryMonth = null;
	let firstLinkedMonth = null;
	const ids = new Set(accounts.map((account) => account.id));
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
		accounts,
		daily,
		points,
		previous,
		firstEntryMonth,
		firstLinkedMonth
	};
}
/** One line in the chart. If id is null, it is the total. */
function valueOf(point, id) {
	return id === null ? point.total : point.balances.get(id) ?? 0;
}
/** Ticks in steps of 1, 2, or 5 × 10^n that always include 0 (ascending). */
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
/**
* Turns input such as "1,250,000", "1.250.000", "１２５００００円", or "-5000" into an integer, or null if it cannot be read.
* Yen has no decimals, so a separator counts as digit grouping only when 3 digits follow the last one ("1,5" is not read).
*/
function parseYen(text) {
	const normalized = text.normalize("NFKC").replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15)).replace(/[−‐ー]/g, "-").replace(/[\s円¥\\\u200e\u200f\u061c]/g, "");
	const match = /^([+-]?)(\d{1,13}|\d{1,3}([.,'’٬])(?:\d{2,3}\3)*\d{3})$/.exec(normalized);
	if (!match) return null;
	const value = Number(match[2]?.replace(/\D/g, ""));
	if (value >= 0x9184e72a000) return null;
	return match[1] === "-" && value ? -value : value;
}
// src/chart.ts
var LINE_HEIGHT = 240;
var BAR_HEIGHT = 110;
var TOP = 12;
var HEIGHT = 428;
var LABEL_GAP = 14;
var canvas = document.createElement("canvas").getContext("2d");
/** Width of the axis text (12px). Measured, because it varies widely between languages. */
function textWidth(text) {
	if (!canvas) return text.length * 9;
	canvas.font = `12px ${getComputedStyle(document.body).fontFamily}`;
	return canvas.measureText(text).width;
}
/**
* The ticks and the bottom of the vertical axis. The bottom follows the actual minimum rather than a tick,
* so that a slightly negative value (such as card payments) does not leave a whole tick of empty space.
*/
function axis(values, intervals) {
	const ticks = niceTicks(values, intervals);
	const lowest = Math.min(0, ...values);
	if (lowest === 0) return [ticks, 0];
	const min = Math.max(ticks[0] ?? 0, lowest - ((ticks.at(-1) ?? 0) - lowest) * .04);
	return [ticks.filter((tick) => tick >= min), min];
}
/** Draws the chart in host. The caller is responsible for redrawing when the width changes. */
function drawChart(host, view, series) {
	const { points, previous, daily } = view;
	const width = Math.max(host.clientWidth, 280);
	const values = points.flatMap((point) => series.map(({ id }) => valueOf(point, id)));
	const deltas = points.map((point, i) => point.total - (points[i - 1] ?? previous).total);
	const [lineTicks, lineMin] = axis(values, 5);
	const [barTicks, barMin] = axis(deltas, 3);
	const labels = [...lineTicks, ...barTicks].map(axisLabel);
	const left = Math.max(...labels.map(textWidth)) + 18;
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
		"aria-label": tr("chart.aria")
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
	}, `${tr("total")} – ${tr(daily ? "delta.daily" : "delta.monthly")}`));
	const dayText = daily ? shortDay : shortMonth;
	const labelWidth = Math.max(...points.map(({ date }) => textWidth(dayText(date))));
	const every = Math.max(1, Math.ceil((labelWidth + LABEL_GAP) / band));
	points.forEach(({ date }, i) => {
		if ((points.length - 1 - i) % every !== 0) return;
		chart.append(svg("text", {
			class: "nwh-axis",
			x: x(i),
			y: 422,
			"text-anchor": "middle"
		}, dayText(date)));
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
	host.dir = "ltr";
	tooltip.dir = document.documentElement.dir;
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
		const from = active < 0 ? points.length : active;
		const next = {
			ArrowLeft: from - 1,
			ArrowRight: from + 1,
			Home: 0,
			End: last
		}[event.key];
		if (event.key === "Escape") hide();
		if (next === void 0) return;
		event.preventDefault();
		show(Math.min(last, Math.max(0, next)));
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
	if (!Array.isArray(list)) throw new ModuleError("error.response");
	return list.filter(isObject).flatMap((item) => {
		if (flag(item["archived"])) return [];
		const id = Number(item["id"]);
		const balance = Number(item["current_balance"]);
		if (!Number.isFinite(id) || !Number.isFinite(balance)) throw new ModuleError("error.response");
		const currency = typeof item["currency"] === "string" ? item["currency"] : null;
		return [{
			id,
			name: String(item["name"] || `#${id}`),
			balance,
			currency
		}];
	});
}
function parseEntries(response) {
	const list = dataOf(response);
	if (!Array.isArray(list)) throw new ModuleError("error.response");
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
/** Retries after a delay, only on 429 (too many requests). */
async function getWithRetry(api, path, signal) {
	for (let attempt = 0;; attempt += 1) {
		signal.throwIfAborted();
		try {
			return await api.get(path, { signal });
		} catch (error) {
			const delay = RETRY_MS[attempt];
			if (!isObject(error) || error["status"] !== 429 || delay === void 0) throw error;
			const retryAfter = Number(error["retryAfter"]) * 1e3 || 0;
			const ms = Math.min(Math.max(delay, retryAfter), 6e4);
			await new Promise((resolve) => setTimeout(resolve, ms));
		}
	}
}
/** Processes at most CONCURRENCY items at a time. If any one fails, the rest are aborted. */
async function runPool(items, signal, task) {
	const controller = new AbortController();
	const active = AbortSignal.any([signal, controller.signal]);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const item = items[next];
			next += 1;
			await task(item, active);
		}
	};
	try {
		await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
	} catch (error) {
		controller.abort();
		throw error;
	}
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
	let personal = initial?.personal;
	/** What is passed to the UI. A copy, so that changes to months during loading do not mix into the displayed balances. */
	const snapshotOf = (accounts, today) => ({
		accounts,
		months: new Map(months),
		today
	});
	const fetchAccounts = async (signal) => parseAccounts(await getWithRetry(api, "/budget/accounts", signal));
	/** Whether the budget is in personal mode. In shared mode every scope gives the same result, so one request is enough. */
	const fetchPersonal = async (signal) => {
		try {
			const data = dataOf(await getWithRetry(api, "/preferences", signal));
			return !(isObject(data) && data["budget_mode"] === "shared");
		} catch (error) {
			if (signal.aborted) throw error;
			return true;
		}
	};
	const fetchEntries = async (month, bothScopes, signal) => {
		const scopes = bothScopes ? ["mine", "household"] : ["household"];
		const lists = await Promise.all(scopes.map(async (scope) => parseEntries(await getWithRetry(api, `/budget?month=${month}&scope=${scope}`, signal))));
		return [...new Map(lists.flat().map((entry) => [entry.id, entry])).values()];
	};
	/** Whether the stored balances match those calculated backward from the current balances. */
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
	const save = (accounts, personal, today) => {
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
			personal,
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
		cached: () => initial ? snapshotOf(initial.accounts, initial.today) : null,
		async load({ range, force = false, signal, onProgress }) {
			const today = todayKey(now());
			const wanted = recentMonths(monthOf(today), Math.max(range, FRESH_MONTHS));
			const recent = wanted.slice(0, FRESH_MONTHS);
			const [firstAccounts, mode] = await Promise.all([fetchAccounts(signal), fetchPersonal(signal)]);
			let accounts = firstAccounts;
			if (mode !== personal) months.clear();
			personal = mode;
			if (!accounts.length) return snapshotOf(accounts, today);
			const fetched = /* @__PURE__ */ new Set();
			const fetchMonths = async (list) => {
				const total = fetched.size + list.length;
				await runPool(list, signal, async (month, active) => {
					const data = aggregate(await fetchEntries(month, mode, active));
					active.throwIfAborted();
					months.set(month, {
						...data,
						at: now().getTime()
					});
					fetched.add(month);
					if (recent.every((item) => fetched.has(item))) onProgress?.(snapshotOf(accounts, today), fetched.size, total);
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
			save(accounts, mode, today);
			return snapshotOf(accounts, today);
		},
		async fetchFresh(list, signal) {
			const mode = await fetchPersonal(signal);
			const entries = [];
			await runPool(list, signal, async (month, active) => {
				entries.push(...await fetchEntries(month, mode, active));
			});
			return {
				accounts: await fetchAccounts(signal),
				entries
			};
		}
	};
}
// src/adjust.ts
/** Transactions with this name are treated as the previous adjustment. Do not change it, so that those saved by v1 can still be updated. */
var ADJUSTMENT_TITLE = "資産推移モジュールによる残高調整";
function validateRequest(request) {
	const { date, today } = request;
	if (!isValidDate(date)) return "error.date";
	if (date > today) return "error.future";
	if (monthOf(date) < shiftMonth(monthOf(today), -119)) return "error.too_old";
	return null;
}
/** entries must contain every transaction from the month of request.date through this month. */
function planAdjustment(account, entries, request) {
	const { date, target, today } = request;
	const own = entries.filter((entry) => entry.account_id === account.id && !entry.is_pending);
	const later = own.filter((entry) => entry.date > date && entry.date <= today).reduce((sum, entry) => sum + entry.amount, 0);
	const ledger = cents(account.balance - later);
	const correction = Math.round(target - ledger);
	const existing = own.filter((entry) => entry.date === date && entry.title === "資産推移モジュールによる残高調整" && !entry.is_recurring && entry.recurrence_parent_id === null && entry.transfer_entry_id === null);
	if (existing.length > 1) throw new ModuleError("error.duplicate");
	const old = existing[0];
	const previousAmount = old?.amount ?? 0;
	const amount = cents(previousAmount + correction);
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
		action: amount === 0 ? "delete" : "update"
	};
}
function samePlan(a, b) {
	return a.action === b.action && a.entryId === b.entryId && a.amount === b.amount && a.category?.key === b.category?.key;
}
/** The first category for income and for expenses (chosen the same way as yuvomi's default). */
async function defaultCategory(api, amount, lang, signal) {
	const type = amount < 0 ? "expense" : "income";
	const [first] = ((await getWithRetry(api, `/budget/categories?lang=${encodeURIComponent(lang)}`, signal))?.data ?? []).filter((item) => item["type"] === type && typeof item["key"] === "string").sort((a, b) => Number(a["sort_order"]) - Number(b["sort_order"]));
	if (!first) throw new ModuleError("error.category");
	const key = String(first["key"]);
	return {
		key,
		name: String(first["label"] || first["name"] || key)
	};
}
/** Decides what to save from the latest transactions. Does not write anything. */
async function preparePlan(api, loader, request, lang, signal) {
	const months = recentMonths(monthOf(request.today), 120).filter((month) => month >= monthOf(request.date));
	const { accounts, entries } = await loader.fetchFresh(months, signal);
	const account = accounts.find((item) => item.id === request.accountId);
	if (!account) throw new ModuleError("error.account");
	const plan = planAdjustment(account, entries, request);
	const category = plan.action === "create" || plan.action === "update" && plan.amount < 0 !== plan.previousAmount < 0 ? await defaultCategory(api, plan.amount, lang, signal) : null;
	return {
		...plan,
		category
	};
}
async function applyPlan(api, plan, request, idempotencyKey) {
	const { category } = plan;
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
function describe(plan, request) {
	const sentences = [];
	if (plan.action === "none") return tr("plan.none");
	if (plan.action === "delete") return tr("plan.delete", { amount: signedYen(plan.previousAmount) });
	if (plan.action === "create") sentences.push(tr(plan.amount < 0 ? "plan.expense" : "plan.income", {
		date: dateLabel(request.date),
		amount: yen(Math.abs(plan.amount))
	}), tr("plan.stats"));
	else {
		const from = signedYen(plan.previousAmount);
		sentences.push(tr("plan.update", {
			from,
			to: signedYen(plan.amount)
		}));
	}
	if (plan.category) sentences.push(tr("plan.category", { category: plan.category.name }));
	return sentences.join("\n");
}
function openAdjustDialog(options) {
	const { api, loader, accounts, host, signal, onSaved } = options;
	const controller = new AbortController();
	const active = AbortSignal.any([signal, controller.signal]);
	const today = todayKey();
	const dialog = el("dialog", "nwh-dialog");
	const form = el("form");
	form.noValidate = true;
	const title = el("h2", void 0, tr("record"));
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
	amount.dir = "ltr";
	amount.placeholder = plainNumber(125e4);
	const fields = el("fieldset", "nwh-fields");
	fields.append(field(tr("dialog.account"), account), field(tr("date"), date), field(tr("dialog.balance"), amount));
	const review = el("div", "nwh-review");
	review.hidden = true;
	const message = el("p", "nwh-dialog__message");
	message.setAttribute("role", "status");
	const cancel = button(tr("dialog.cancel"), "nwh-button");
	const submit = button(tr("dialog.review"), "nwh-button nwh-button--primary");
	submit.type = "submit";
	const actions = el("div", "nwh-dialog__actions");
	actions.append(cancel, submit);
	form.append(title, el("p", "nwh-note", tr("dialog.note")), fields, review, message, actions);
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
		cancel.textContent = tr("dialog.cancel");
		submit.textContent = tr("dialog.review");
		submit.hidden = false;
		setBusy(false);
	};
	const showReview = (request, plan) => {
		pending = {
			request,
			plan,
			key: newKey()
		};
		const list = el("dl");
		for (const [name, value] of [
			[tr("dialog.ledger"), yen(plan.ledger)],
			[tr("dialog.entered"), yen(request.target)],
			[tr("dialog.difference"), signedYen(plan.correction)]
		]) list.append(el("dt", void 0, name), el("dd", "nwh-num", value));
		review.replaceChildren(list, el("p", void 0, describe(plan, request)));
		review.hidden = false;
		cancel.textContent = tr("dialog.back");
		submit.textContent = tr("dialog.save");
		submit.hidden = plan.action === "none";
		setBusy(false);
	};
	const readRequest = () => {
		const target = parseYen(amount.value);
		if (target === null) return "error.balance";
		const request = {
			accountId: Number(account.value),
			date: date.value,
			target,
			today: todayKey()
		};
		return validateRequest(request) ?? request;
	};
	const onSubmit = async () => {
		const current = pending;
		const request = current ? {
			...current.request,
			today: todayKey()
		} : readRequest();
		if (typeof request === "string") {
			setMessage(tr(request), true);
			return;
		}
		setBusy(true);
		setMessage(tr("status.checking"));
		try {
			const plan = await preparePlan(api, loader, request, language(), active);
			active.throwIfAborted();
			if (pending !== current) return;
			if (!current) {
				showReview(request, plan);
				setMessage("");
				return;
			}
			if (!samePlan(plan, current.plan)) {
				showReview(request, plan);
				setMessage(tr("dialog.changed"), true);
				return;
			}
			setMessage(tr("dialog.saving"));
			writing = true;
			await applyPlan(api, plan, request, current.key);
			writing = false;
			const name = accounts.find((item) => item.id === request.accountId)?.name ?? "";
			onSaved(tr("dialog.saved", {
				account: name,
				date: dateLabel(request.date),
				amount: yen(request.target)
			}));
			dialog.close();
		} catch (error) {
			if (active.aborted || pending !== current) return;
			writing = false;
			setBusy(false);
			setMessage(errorText(error), true);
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
	1,
	6,
	12,
	24,
	36,
	60,
	120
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
	return RANGES.includes(saved) ? saved : 12;
}
var colorOf = (index) => index < COLORS ? `nwh-c-${index + 1}` : "nwh-c-rest";
function render(container, context = {}) {
	const signal = context.signal ?? new AbortController().signal;
	let current = new AbortController();
	const start = () => mount(container, context, AbortSignal.any([signal, current.signal]));
	const restart = () => {
		current.abort();
		current = new AbortController();
		start();
	};
	window.addEventListener("locale-changed", restart, { signal });
	start();
}
function mount(container, context, signal) {
	const loader = createLoader(api, String(context.user?.id ?? ""), storage());
	const visible = readVisible();
	let range = readRange();
	let snapshot = null;
	let view = null;
	let loading = null;
	const toolbar = el("div", "page-toolbar");
	toolbar.append(el("h1", "page-toolbar__title", tr("menu")));
	const body = el("div", "app-page__body");
	const root = el("section", "page-section nwh");
	body.append(root);
	const hero = el("div", "nwh-hero");
	const heroText = el("div");
	const total = el("p", "nwh-hero__value", "—");
	const change = el("p", "nwh-hero__change");
	heroText.append(el("p", "nwh-note", tr("now", { label: tr("total") })), total, change);
	const record = button(tr("record"), "nwh-button nwh-button--primary");
	record.disabled = true;
	const reload = button(tr("reload"), "nwh-button");
	const actions = el("div", "nwh-actions");
	actions.append(record, reload);
	hero.append(heroText, actions);
	const ranges = el("div", "nwh-ranges");
	ranges.setAttribute("role", "group");
	ranges.setAttribute("aria-label", tr("range.label"));
	const rangeButtons = RANGES.map((months) => {
		const node = button(months === 1 ? tr("range.this_month") : period(months), "nwh-range");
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
	cards.setAttribute("aria-label", tr("chart.items"));
	const warning = el("p", "nwh-notice nwh-notice--warning");
	warning.hidden = true;
	const details = el("details", "nwh-details");
	const summary = el("summary", void 0, tr("table.show"));
	const tableHost = el("div", "nwh-table-wrap");
	details.append(summary, tableHost);
	root.append(hero, notice, ranges, status, chart, cards, warning, details);
	container.replaceChildren(toolbar, body);
	/** Items shown as lines and cards. The first is household net worth. */
	const allSeries = () => [{
		id: null,
		name: tr("total"),
		className: "nwh-c-total"
	}, ...(view?.accounts ?? []).map(({ id, name }, i) => ({
		id,
		name,
		className: colorOf(i)
	}))];
	const isVisible = ({ id }) => id === null ? visible.total : visible.accounts[id] !== false;
	const drawLines = () => {
		if (!view) return;
		const series = allSeries().filter(isVisible);
		if (series.length) drawChart(chart, view, series);
		else chart.replaceChildren(el("p", "nwh-empty", tr("chart.empty")));
	};
	const drawCards = () => {
		const now = view?.points.at(-1);
		if (!now) return;
		const nodes = allSeries().map((item) => {
			const { id, name, className } = item;
			const node = button("", "nwh-card");
			node.setAttribute("aria-pressed", String(isVisible(item)));
			const label = el("span", "nwh-card__name");
			label.append(el("i", `nwh-key ${className}`), name);
			node.append(label, el("span", "nwh-num", yen(valueOf(now, id))));
			node.addEventListener("click", () => {
				const next = !isVisible(item);
				if (id === null) visible.total = next;
				else visible.accounts[id] = next;
				node.setAttribute("aria-pressed", String(next));
				write(SERIES_KEY, JSON.stringify(visible));
				drawLines();
			});
			return node;
		});
		cards.replaceChildren(...nodes);
	};
	const drawTable = () => {
		if (!details.open || !view) return;
		const { accounts, points, previous, daily } = view;
		const table = el("table", "nwh-table");
		const head = table.createTHead().insertRow();
		const titles = [
			tr(daily ? "date" : "month"),
			tr("total"),
			tr(daily ? "delta.daily" : "delta.monthly")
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
			const heading = el("th", void 0, i === points.length - 1 ? tr("now", { label }) : label);
			heading.scope = "row";
			row.append(heading, el("td", void 0, yen(point.total)), el("td", trend(delta), signedYen(delta)), ...accounts.map(({ id }) => el("td", void 0, yen(point.balances.get(id) ?? 0))));
		}
		tableHost.replaceChildren(table);
	};
	const drawWarning = ({ accounts, firstEntryMonth, firstLinkedMonth }) => {
		const messages = [];
		if (firstEntryMonth && (!firstLinkedMonth || firstEntryMonth < firstLinkedMonth)) messages.push(firstLinkedMonth ? tr("warn.unlinked_before", { month: monthLabel(firstLinkedMonth) }) : tr("warn.unlinked"));
		if (accounts.some(({ currency }) => (currency ?? "JPY") !== "JPY")) messages.push(tr("warn.currency"));
		warning.textContent = messages.join("\n");
		warning.hidden = messages.length === 0;
	};
	const redraw = () => {
		view = snapshot && buildView(snapshot, range);
		if (!view) return;
		const now = view.points.at(-1)?.total ?? 0;
		const diff = now - view.previous.total;
		total.textContent = yen(now);
		change.replaceChildren(el("strong", trend(diff), signedYen(diff)), ` ${tr("since", { date: dateLabel(view.previous.date) })}`);
		record.disabled = false;
		root.classList.add("nwh--ready");
		drawCards();
		drawLines();
		drawTable();
		drawWarning(view);
	};
	const load = async (force = false) => {
		loading?.abort();
		const controller = new AbortController();
		loading = controller;
		const active = AbortSignal.any([signal, controller.signal]);
		let frame = 0;
		status.classList.remove("nwh-error");
		status.textContent = tr(snapshot ? "status.checking" : "status.loading");
		try {
			const result = await loader.load({
				range,
				force,
				signal: active,
				onProgress(partial, done, count) {
					if (active.aborted) return;
					if (done < count) status.textContent = tr("status.progress", {
						done,
						total: count
					});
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
				snapshot = null;
				view = null;
				total.textContent = "—";
				change.replaceChildren();
				record.disabled = true;
				warning.hidden = true;
				root.classList.remove("nwh--ready");
				status.textContent = tr("status.no_accounts");
			}
		} catch (error) {
			if (active.aborted) return;
			const failed = tr("status.failed", { reason: errorText(error) });
			status.classList.add("nwh-error");
			status.textContent = snapshot ? `${failed} ${tr("status.cached")}` : failed;
		}
	};
	reload.addEventListener("click", () => {
		notice.hidden = true;
		load(true);
	});
	record.addEventListener("click", () => {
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
