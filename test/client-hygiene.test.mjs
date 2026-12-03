// P3.4: рост коллекций, кодирование id, мёртвый код, ручные отметки, пауза.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

test('P3.4: мёртвой переменной videoList больше нет', () => {
  assert.ok(!app.includes('const videoList = bodyVideos.map(unwrap);'), 'осталась неиспользуемая переменная');
});

test('P3.4: id ленты в адресе значка кодируется', () => {
  const line = app.split('\n').find((row) => row.includes('/api/favicon?f=') && row.includes('feed.id')) ?? '';
  assert.ok(line.includes('encodeURIComponent(feed.id)'), 'id подставляется без кодирования: ' + line.trim());
});

test('P3.4: неудачный запрос счётчиков снимает отметку', () => {
  const block = app.slice(app.indexOf('async function requestCommentCounts'), app.indexOf('async function requestCommentCounts') + 1500);
  assert.ok(block.includes('countsRequested.delete(id)'), 'отметка остаётся на 5 минут после ошибки');
});

test('P3.4: ручная отметка запоминается и в горячей клавише, и кликом', () => {
  const keyboard = app.slice(app.indexOf("case 'm': {"), app.indexOf("case 'm': {") + 900);
  assert.ok(keyboard.includes('rememberManualRead('), 'клавиша m не запоминает решение');
  const click = app.slice(app.indexOf("const readBtn = event.target.closest('[data-read]')"), app.indexOf("const readBtn = event.target.closest('[data-read]')") + 700);
  assert.ok(click.includes('rememberManualRead('), 'клик не запоминает решение');
});

test('P3.4: коллекции не растут бесконечно', () => {
  assert.ok(app.includes('function rememberManualRead('), 'нет ограничения ручных отметок');
  assert.ok(app.includes('MANUAL_READ_LIMIT'), 'нет предела размера');
  assert.ok(app.includes('function rememberFaviconFailed('), 'нет ограничения списка неудачных значков');
  assert.ok(app.includes('FAVICON_FAILED_LIMIT'), 'нет предела списка значков');
});

test('P3.4: вместо паузы 1,5 с — короткие попытки', () => {
  assert.ok(!app.includes('setTimeout(r, 1500)'), 'осталась фиксированная пауза');
  const block = app.slice(app.indexOf('let added = merge('), app.indexOf('let added = merge(') + 900);
  assert.ok(block.includes('attempt < 3'), 'нет повторных попыток');
});
