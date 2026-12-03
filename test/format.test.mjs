// P3.11: чистые помощники интерфейса вынесены из app.js в модуль.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { esc, shortNumber, plural, safeHttpUrl, isNetworkError, letterSvg } from '../public/format.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

test('P3.11: экранирование', () => {
  assert.equal(esc('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.equal(esc(null), '');
  assert.equal(esc(42), '42');
});

test('P3.11: компактные числа', () => {
  assert.equal(shortNumber(999), '999');
  assert.equal(shortNumber(1200), '1,2 тыс.');
  assert.equal(shortNumber(40447), '40,4 тыс.');
  assert.equal(shortNumber(150000), '150 тыс.');
  assert.equal(shortNumber(2500000), '2,5 млн');
  assert.equal(shortNumber(-5), '');
  assert.equal(shortNumber('мусор'), '');
});

test('P3.11: склонения', () => {
  const forms = ['статья', 'статьи', 'статей'];
  assert.equal(plural(1, ...forms), 'статья');
  assert.equal(plural(2, ...forms), 'статьи');
  assert.equal(plural(5, ...forms), 'статей');
  assert.equal(plural(11, ...forms), 'статей');
  assert.equal(plural(21, ...forms), 'статья');
  assert.equal(plural(112, ...forms), 'статей');
});

test('P3.11: адреса ограничены http/https', () => {
  assert.equal(safeHttpUrl('https://example.com/a'), 'https://example.com/a');
  assert.equal(safeHttpUrl('/путь', 'https://example.com/base/'), 'https://example.com/%D0%BF%D1%83%D1%82%D1%8C');
  assert.equal(safeHttpUrl('javascript:alert(1)'), '');
  assert.equal(safeHttpUrl('data:text/html,<b>'), '');
  assert.equal(safeHttpUrl(''), '');
});

test('P3.11: сетевые ошибки распознаются', () => {
  assert.equal(isNetworkError('TypeError: Failed to fetch'), true);
  assert.equal(isNetworkError('нет сети и кэша'), true);
  assert.equal(isNetworkError('статья не найдена'), false);
  assert.equal(isNetworkError(null), false);
});

test('P3.11: заглушка рисует букву ленты и не зависит от состояния', () => {
  const svg = letterSvg('feed-1', 'Хабр');
  assert.match(svg, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, />Х</, 'нет буквы ленты');
  assert.match(svg, /fill="hsl\(\d+ 32% 32%\)"/, 'нет цвета от id');
  // Один и тот же id — один и тот же цвет.
  assert.equal(letterSvg('feed-1', 'A'), letterSvg('feed-1', 'A'));
  assert.match(letterSvg('feed-2', ''), />\?</, 'без названия должна быть «?»');
  assert.match(letterSvg('feed-3', '<b>'), /&lt;/, 'буква не экранируется');
});

test('P3.11: в app.js этих определений больше нет', () => {
  assert.ok(!app.includes('const esc = (s) =>'), 'esc остался в app.js');
  assert.ok(!app.includes('const shortNumber = (value) =>'), 'shortNumber остался');
  assert.ok(!app.includes('function safeHttpUrl(value, base)'), 'safeHttpUrl осталась');
  assert.ok(app.includes("from './format.js'"), 'нет импорта модуля');
  assert.ok(!app.includes("import { mergeSettings } from './settings-merge.js';\nimport { esc"),
    'импорт вставлен дважды');
});
