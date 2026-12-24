import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const DIR = new URL('../modules/net-worth-history/locales/', import.meta.url);
// The same 27 languages as yuvomi's public/locales
const LOCALES =
    'ar cs de el en es fa fil fr hi hu id it ja ko nb nl pl pt pt-BR ru sv tr uk vi zh zh-Hant';

const load = (locale: string): Record<string, string> =>
    JSON.parse(readFileSync(new URL(`${locale}.json`, DIR), 'utf8'));
const placeholders = (text = ''): string[] => (text.match(/\{\{\w+\}\}/g) ?? []).sort();

test('all 27 languages are present', () => {
    const files = readdirSync(DIR).map((name) => name.replace(/\.json$/, ''));
    assert.deepEqual(files.sort(), LOCALES.split(' ').sort());
});

test('keys and placeholders match English in every language', () => {
    const en = load('en');
    for (const locale of LOCALES.split(' ')) {
        const data = load(locale);
        assert.deepEqual(Object.keys(data), Object.keys(en), locale);
        for (const [key, text] of Object.entries(data)) {
            assert.ok(text.trim(), `${locale}: ${key}`);
            assert.deepEqual(placeholders(text), placeholders(en[key]), `${locale}: ${key}`);
        }
    }
});

test('the menu name in module.json can be translated', () => {
    const manifest = JSON.parse(readFileSync(new URL('../module.json', DIR), 'utf8'));
    assert.ok(manifest.menu.labelKey in load(manifest.i18n.defaultLocale));
});
