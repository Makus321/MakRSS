// Экранирование и ссылки: P0.7 (анонс в Fever-HTML) и P0.9 (ссылка заголовка).
//
// Проверки статические: itemHtml живёт внутри фабрики ядра, а ссылка заголовка
// рендерится в браузере. Поведение дополнительно проверяется пробой в браузере.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const core = read('reader-core.mjs');
const app = read('public/app.js');

test('P0.7: анонс из ленты экранируется перед вставкой в HTML', () => {
  // Было `<p>${item.excerpt}</p>`: анонс из чужой ленты мог содержать разметку.
  assert.ok(core.includes('const escapeHtmlText = (value) =>'), 'нет функции экранирования');
  assert.ok(core.includes('<p>${escapeHtmlText(item.excerpt)}</p>'), 'анонс не экранируется');
  assert.ok(!core.includes('<p>${item.excerpt}</p>'), 'старый вариант без экранирования вернулся');
});

test('P0.7: экранирование покрывает скобки, кавычки и амперсанд', () => {
  const start = core.indexOf('const escapeHtmlText = (value) =>');
  assert.ok(start > 0, 'не найдена функция');
  const body = core.slice(start, core.indexOf('const itemHtml', start));
  assert.ok(body.includes('&amp;'), 'не экранируется амперсанд');
  assert.ok(body.includes('&lt;'), 'не экранируются угловые скобки');
  assert.ok(body.includes('&quot;'), 'не экранируются двойные кавычки');
  assert.ok(body.includes('&#39;'), 'не экранируются одинарные кавычки');
});

test('P0.9: заголовок карточки не строит ссылку без проверки схемы', () => {
  assert.ok(app.includes('const titleHref = safeHttpUrl(item.link);'), 'нет проверки схемы');
  assert.ok(app.includes('href="${esc(titleHref)}"'), 'ссылка строится не из проверенного адреса');
  assert.ok(!app.includes('? `<a href="${esc(item.link)}"'), 'старый вариант с esc(item.link) вернулся');
});