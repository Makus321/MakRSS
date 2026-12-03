// P2.23: «следующая статья» не оставляет панель действий скрытой.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const start = app.indexOf('async function goRelative(id, delta)');
assert.ok(start > 0, 'не найдена goRelative');
const fn = app.slice(start, app.indexOf('scrollArticleToTop(targetEl);', start) + 400);

test('P2.23: список перерисовывается, если карточки ещё нет', () => {
  assert.ok(fn.includes('if (!targetEl)'), 'нет проверки отсутствия карточки');
  assert.ok(fn.includes('renderList();'), 'список не перерисовывается');
  const render = fn.indexOf('renderList();');
  const scroll = fn.indexOf('scrollArticleToTop(targetEl);');
  assert.ok(render < scroll, 'перерисовка идёт после прокрутки');
});

test('P2.23: кнопки возвращаются сразу после перехода', () => {
  const scroll = fn.indexOf('scrollArticleToTop(targetEl);');
  const restore = fn.indexOf('positionArticleActions();', scroll);
  assert.ok(restore > scroll, 'панель действий не восстанавливается');
});

test('P2.23: если карточки нет вовсе, кнопки тоже возвращаются', () => {
  const first = fn.indexOf('if (!targetEl)');
  const second = fn.indexOf('if (!targetEl)', first + 1);
  assert.ok(second > first, 'нет второй проверки');
  const branch = fn.slice(second, fn.indexOf('state.selectedId', second));
  assert.ok(branch.includes('positionArticleActions();'), 'кнопки остаются скрытыми');
  assert.ok(branch.includes('toast('), 'нет сообщения о неудаче');
});
