// Formats text, dates, and numbers for the display language.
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
    // In Arabic even narrowSymbol gives "JP¥", which gets out of order in right-to-left text
    return format.format(value).replace('JP¥', '¥');
}

function day(date: string, options: Intl.DateTimeFormatOptions): string {
    const locale = language();
    // Totals are grouped by Gregorian month, so use the Gregorian calendar even in Persian and similar languages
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

/** "6 months", "1 year", and so on. */
export function period(months: number): string {
    const [value, unit] = months < 12 ? [months, 'month'] : [months / 12, 'year'];
    return number(value, { style: 'unit', unit, unitDisplay: 'short' }, language());
}

export const monthLabel = (date: string): string => day(date, { year: 'numeric', month: 'long' });
export const dateLabel = (date: string): string => day(date, { dateStyle: 'long' });
/** The chart always runs left to right, so remove the direction control characters found in Arabic dates. */
const plain = (text: string): string => text.replace(/[\u200e\u200f\u061c]/g, '');

export const shortMonth = (date: string): string =>
    plain(day(date, { year: '2-digit', month: 'numeric' }));
export const shortDay = (date: string): string =>
    plain(day(date, { month: 'numeric', day: 'numeric' }));
