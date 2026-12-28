// 28.12: пока читают комментарии, фоновые обновления не перечитывают их
// (новые вставятся выше и сдвинут текст) и не пересобирают список.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');

const section = (from, to) => {
  const a = app.indexOf(from);
  assert.ok(a >= 0, 'не найдено: ' + from);
  return app.slice(a, to ? app.indexOf(to, a) : a + 2500);
};

test('commentsOpen(): раскрытая статья с загруженными комментариями', () => {
  const fn = section('function commentsOpen()', 'function refreshStaleComments()');
  assert.ok(fn.includes('for (const id of state.expandedItems)'), 'не смотрит expandedItems');
  assert.ok(fn.includes('if (state.comments.get(id)?.ok) return true;'), 'не проверяет загруженность комментариев');
  assert.ok(fn.includes('for (const id of state.commentsOnly)'), 'не смотрит commentsOnly');
});

test('автообновление комментариев не запускается, пока их читают', () => {
  const fn = section('function refreshStaleComments()', 'function maxCommentId');
  const head = fn.slice(0, 400);
  assert.ok(head.includes('if (commentsOpen()) return;'), 'refreshStaleComments снова обновляет комментарии при открытии');
  assert.ok(fn.includes('loadComments(id, true);'), 'ручное/автоматическое обновление должно остаться');
});

test('фоновые перерисовки не идут, пока комментарии раскрыты', () => {
  assert.ok(app.includes('const backgroundBlocked = () => (state.listFrozen && listSelectionActive()) || commentsOpen();'),
    'patchCard/patchComments снова патчат фон во время чтения комментариев');
  assert.ok(section('function renderListSoon()', 'document.addEventListener').includes('if (commentsOpen()) { state.deferredRender = true; return; }'),
    'renderListSoon не откладывает перерисовку');
  assert.ok(section('function flushScrollWork()', 'function markBrokenImages').includes('state.deferredRender && !commentsOpen()'),
    'flushScrollWork не проверяет commentsOpen');
  assert.ok(app.includes('state.scrolling || commentsOpen()) return;'), 'selectionchange не проверяет commentsOpen');
  assert.ok(section('function verifyItemsOnce()', 'async function pullNewItems').includes('if (commentsOpen()) return;'),
    'verifyItemsOnce снова сбрасывает снимок во время чтения');
  assert.ok(app.includes('if (freshCount && !(state.listFrozen && state.snapshot) && !commentsOpen()) renderList();'),
    'loadData changed снова перерисовывает список');
  assert.ok(app.includes('if ((state.listFrozen && state.snapshot) || commentsOpen()) {'),
    'loadData не учитывает открытые комментарии');
});

test('после сворачивания отложенная перерисовка выполняется', () => {
  const fn = section('function collapseItem(id)', 'function scrollInList');
  assert.ok(fn.includes('state.deferredRender = false;'), 'deferredRender не сбрасывается');
  assert.ok(fn.includes('renderList();'), 'renderList не вызывается');
});
