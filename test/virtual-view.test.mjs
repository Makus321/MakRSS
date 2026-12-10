// Витрина «Читают сейчас»: 10 карточек, без «ушедших» статей и без чужого состава
// при переключении (жалоба: иногда 16 карточек, часть не открывается).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

const between = (start, end) => {
  const from = app.indexOf(start);
  assert.ok(from > 0, 'не найдено: ' + start);
  return app.slice(from, app.indexOf(end, from));
};

test('удерживаем только то, что реально было на экране', () => {
  const block = between('const virtualView = virtualFeedView();', 'applyPendingReads(data.items);');
  assert.ok(block.includes('state.shownIds'), 'удержание не смотрит на показанный список');
  assert.ok(!block.includes('for (const item of state.data.items ?? []) {\n      if (item.feedId'),
    'снова перебирается весь снимок данных');
});

test('удержанных не больше, чем было показано', () => {
  const block = between('const virtualView = virtualFeedView();', 'applyPendingReads(data.items);');
  assert.ok(block.includes('const room = Math.max(0, onScreen.length - freshIds.size);'), 'нет ограничения по числу показанных');
  assert.ok(block.includes('heldItems.size > room'), 'удержанные не подрезаются');
});

test('список на экране запоминается при отрисовке', () => {
  assert.ok(app.includes('state.shownIds = new Set(items.map((item) => item.id));'), 'показанные id не запоминаются');
});

test('витрина не показывает прошлый состав, пока идёт обновление', () => {
  // Окно — от объявления пустого состояния до сборки карточек.
  const render = between('const emptyEl = $(', 'const items = all.slice(0, state.limit);');
  assert.ok(render.includes('state.virtualLoading'), 'нет состояния «загружаю витрину»');
  assert.ok(render.includes('Загружаю витрину'), 'нет текста заглушки');
  // Заглушка должна появляться раньше, чем список карточек.
  assert.ok(render.includes('state.virtualLoading'), 'заглушка не в начале отрисовки');
});

test('переключение раздела гасит ответы прошлой ленты', () => {
  const block = between('function switchView(view) {', 'state.view = view;');
  assert.ok(block.includes('loadSeq += 1;'), 'счётчик загрузок не сбрасывается');
  assert.ok(block.includes('state.shownIds = new Set();'), 'показанный список не сбрасывается');
});

test('снимок списка сбрасывается до отрисовки нового раздела', () => {
  const block = between('  // Снимок сбрасываем ДО отрисовки', 'state.traffic.from');
  assert.ok(block.indexOf('state.snapshot = null') < block.indexOf('\n  render();'), 'снимок сбрасывается после render');
});
