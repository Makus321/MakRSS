// Карточка без обложки: картинка из текста, служебное превью или заглушка.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const core = readFileSync(path.join(ROOT, 'reader-core.mjs'), 'utf8');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

test('обложка берётся из текста статьи, если её нет в ленте', () => {
  assert.match(core, /function firstBodyImage\(/, 'нет функции выбора картинки из текста');
  const at = core.indexOf('const fromBody = firstBodyImage(');
  assert.ok(at > 0, 'картинка из текста не используется');
});

test('служебное превью сайта используется только после проверки', () => {
  assert.match(core, /await reachableImage\(article\.image\)/, 'превью не проверяется');
});

test('значок доступен для витрины «Читают сейчас»', () => {
  const at = core.indexOf('async function serveFavicon');
  const block = core.slice(at, at + 700);
  assert.ok(block.includes('HABR_NOW_ID'), 'у витрины нет значка');
});

test('битая миниатюра заменяется буквой', () => {
  assert.match(app, /function letterPlaceholder\(/, 'нет буквенной заглушки');
  assert.match(app, /data:image\/svg\+xml/, 'заглушка не подставляется');
  assert.match(app, /img\.dataset\.letter/, 'нет защиты от повторной подстановки');
});