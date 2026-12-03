// Единый номер сборки: клиент, стили и кэш оболочки живут под одним числом.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const index = read('public/index.html');
const sw = read('public/sw.js');
const app = read('public/app.js');
const bump = read('tools/bump-version.mjs');

const build = (re, text) => re.exec(text)?.[1] ?? '';

test('номер сборки одинаков в index.html и sw.js', () => {
  const appNum = build(/app\.js\?v=(\d+)/, index);
  const styleNum = build(/style\.css\?v=(\d+)/, index);
  const metaNum = build(/<meta name="shell-version" content="(\d+)">/, index);
  const cacheNum = build(/const CACHE = 'rss-shell-v(\d+)'/, sw);
  assert.ok(appNum, 'нет номера у app.js');
  assert.equal(styleNum, appNum, 'стили живут под другим номером');
  assert.equal(metaNum, appNum, 'метка оболочки расходится со сборкой');
  assert.equal(cacheNum, appNum, 'кэш воркера расходится со сборкой');
});

test('bump-version поднимает все четыре места одним числом', () => {
  assert.ok(bump.includes('app.js?v=${next}'), 'адрес скрипта не обновляется');
  assert.ok(bump.includes('style.css?v=${next}'), 'адрес стилей не обновляется');
  assert.ok(bump.includes('rss-shell-v${next}'), 'имя кэша не обновляется');
  assert.ok(bump.includes('${next}$2'), 'метка shell-version не обновляется');
  assert.ok(!bump.includes('current.style'), 'остался отдельный счётчик стилей');
  assert.ok(!bump.includes('current.cache'), 'остался отдельный счётчик кэша');
});

test('--style больше не принимается', () => {
  assert.ok(bump.includes("args.includes('--style')"), 'флаг не проверяется');
  assert.ok(bump.includes('номер сборки один'), 'нет понятного сообщения');
});

test('подвал показывает сборку и версию разбора, без отдельных чисел стилей', () => {
  assert.ok(app.includes("APP_VERSION + '.' + parseVersion"), 'подвал собирается не из двух чисел');
  assert.ok(!app.includes('styleVersion'), 'осталось отдельное число стилей');
  assert.ok(app.includes('кэш оболочки — один номер'), 'нет пояснения в подсказке');
});
