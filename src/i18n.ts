// 表示言語に合わせた文言・日付・数値の整形。
import * as i18n from '/i18n.js';
import { type Key, ModuleError } from './keys.ts';

export function tr(key: Key, params?: Record<string, string | number>): string {
    return i18n.t(`extensions.net-worth-history.${key}`, params);
}

export function errorText(error: unknown): string {
    if (error instanceof ModuleError) return tr(error.key);
    return error instanceof Error && error.message ? error.message : tr('error.unknown');
}

function valid(tag: string | undefined): string {
    try {
        return Intl.getCanonicalLocales(tag || 'en')[0] ?? 'en';
    } catch {
        return 'en';
    }
}

export const language = (): string => valid(i18n.getLocale?.() || document.documentElement.lang);
const region = (): string => valid(i18n.getFormatLocale?.() || language());

const formats = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();

function cached<T extends Intl.NumberFormat | Intl.DateTimeFormat>(
    locale: string,
    options: object,
    create: () => T,
): T {
    const key = locale + JSON.stringify(options);
    const found = (formats.get(key) as T | undefined) ?? create();
    formats.set(key, found);
    return found;
}

function number(value: number, options: Intl.NumberFormatOptions, locale = region()): string {
    const format = cached(locale, options, () => new Intl.NumberFormat(locale, options));
    // アラビア語は narrowSymbol でも「JP¥」になり、右から左の文中で並びが崩れる
    return format.format(value).replace('JP¥', '¥');
}

function day(date: string, options: Intl.DateTimeFormatOptions): string {
    const locale = language();
    // 集計が西暦の月単位なので、ペルシア語などでも西暦で表示する
    const all = { ...options, calendar: 'gregory', timeZone: 'UTC' };
    return cached(locale, all, () => new Intl.DateTimeFormat(locale, all)).format(
        new Date(`${date}T00:00:00Z`),
    );
}

const YEN = {
    style: 'currency',
    currency: 'JPY',
    currencyDisplay: 'narrowSymbol',
    maximumFractionDigits: 0,
} as const;

export const yen = (value: number): string => number(Math.round(value) || 0, YEN);

export const signedYen = (value: number): string =>
    number(Math.round(value) || 0, { ...YEN, signDisplay: 'exceptZero' });

export const plainNumber = (value: number): string => number(value, {});

export const axisLabel = (value: number): string =>
    number(value, { ...YEN, notation: 'compact', maximumFractionDigits: 1 });

/** 「6か月」「1年」など。 */
export function period(months: number): string {
    const [value, unit] = months < 12 ? [months, 'month'] : [months / 12, 'year'];
    return number(value, { style: 'unit', unit, unitDisplay: 'short' }, language());
}

export const monthLabel = (date: string): string => day(date, { year: 'numeric', month: 'long' });
export const dateLabel = (date: string): string => day(date, { dateStyle: 'long' });
/** グラフは常に左から右なので、アラビア語の日付に入る向きの制御文字を外す。 */
const plain = (text: string): string => text.replace(/[\u200e\u200f\u061c]/g, '');

export const shortMonth = (date: string): string =>
    plain(day(date, { year: '2-digit', month: 'numeric' }));
export const shortDay = (date: string): string =>
    plain(day(date, { month: 'numeric', day: 'numeric' }));
