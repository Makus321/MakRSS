// Значок комментариев обновляется сразу после загрузки и перезапрашивается по TTL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

test('значок обновляется сразу после загрузки комментариев', () => {
  assert.ok(app.includes('function refreshCommentChip(id)'), 'нет функции обновления значка');
  const load = app.slice(app.indexOf('async function loadComments'), app.indexOf('async function loadComments') + 6000);
  const assign = load.indexOf('item.commentsCount = payload.total');
  const chip = load.indexOf('refreshCommentChip(id)');
  assert.ok(assign > 0, 'счётчик не берётся из ответа');
  assert.ok(chip > assign, 'значок обновляется не после присвоения счётчика');
  // Точечное обновление: сама функция меняет текст значка, а не перерисовывает карточку.
  const fn = app.slice(app.indexOf('function refreshCommentChip'), app.indexOf('function refreshCommentChip') + 700);
  assert.ok(fn.includes('.comment-chip'), 'значок не находится');
  assert.ok(fn.includes('insertAdjacentHTML'), '«+N» не добавляется');
});

test('счётчики перезапрашиваются по времени, а не один раз за сессию', () => {
  assert.ok(app.includes('const countsRequested = new Map();'), 'счётчики запоминаются навсегда');
  assert.ok(app.includes('COMMENTS_COUNT_TTL'), 'нет периода перезапроса');
  assert.ok(app.includes('COMMENTS_COUNT_TTL = 5 * 60_000'), 'период не 5 минут');
  const fn = app.slice(app.indexOf('async function requestCommentCounts'), app.indexOf('async function requestCommentCounts') + 1400);
  assert.ok(fn.includes('countsRequested.get(i.id)'), 'TTL не проверяется');
  assert.ok(fn.includes('countsRequested.set(id, now)'), 'время запроса не запоминается');
});

test('после обновления счётчиков значок обновляется без patchCard', () => {
  const fn = app.slice(app.indexOf('async function requestCommentCounts'), app.indexOf('async function requestCommentCounts') + 1600);
  assert.ok(fn.includes('refreshCommentChip(id)'), 'значки не обновляются');
  assert.ok(!fn.includes('patchCard(id, { background: true })'), 'карточка пересобирается целиком');
});