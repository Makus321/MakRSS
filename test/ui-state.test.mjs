// P2.25: 12 правок состояния интерфейса.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

/** Окно исходника от первого вхождения `from` (после `skip` символов). */
const window = (from, length, skip = 0) => {
  const start = app.indexOf(from, skip);
  assert.ok(start > 0, 'не найден фрагмент: ' + from);
  return app.slice(start, start + length);
};

test('P2.25: подсказка пустого дерева достижима', () => {
  const guard = window('if (feeds.length || folders.length) {', 400);
  assert.ok(guard.includes('data-tail="root"'), 'хвост дерева добавляется всегда');
  const placeholder = window('Подписок нет', 200);
  assert.ok(placeholder.includes('Подписок нет'), 'нет подсказки');
});

test('P2.25: обработчики ленты проверяют её наличие', () => {
  assert.ok(window('async function renameFeedPrompt', 400).includes('if (!feed) return;'), 'rename без проверки');
  const remove = window('async function removeFeedPrompt', 800);
  assert.ok(remove.includes('if (!feed) return;'), 'remove без проверки');
  assert.ok(remove.includes('resetSnapshot();'), 'нет сброса снимка после удаления');
  assert.ok(remove.includes('resetHistory();'), 'нет сброса истории после удаления');
});

test('P2.25: после перетаскивания папки дерево перерисовывается', () => {
  const drop = window("$('#tree').addEventListener('drop'", 3000);
  const save = drop.indexOf('saveTree()');
  const render = drop.indexOf('renderSidebar();');
  assert.ok(save > 0, 'нет сохранения');
  assert.ok(render > 0, 'дерево не перерисовывается');
  assert.ok(render < save, 'перерисовка идёт после сохранения');
});

test('P2.25: таймер автопрокрутки останавливается при любом завершении', () => {
  assert.ok(app.includes("document.addEventListener('dragend', stopDragScroll)"), 'нет dragend на документе');
  assert.ok(app.includes("document.addEventListener('drop', stopDragScroll, true)"), 'нет drop на документе');
});

test('P2.25: снимок чистится только при неудачной установке звезды', () => {
  const star = window('async function toggleStar', 3000);
  assert.ok(star.includes('if (next) state.snapshot?.ids?.delete(id);'), 'снимок чистится всегда');
});

test('P2.25: переключатель докачки обрабатывает ошибку', () => {
  const handler = window("$('#set-fetch-full').addEventListener", 700);
  assert.ok(handler.includes('try {'), 'нет try');
  assert.ok(handler.includes('catch (err)'), 'нет catch');
  assert.ok(handler.includes("state.settings.fetchFull === false ? 'no' : 'yes'"), 'значение не откатывается');
});

test('P2.25: кнопки очереди обновляют состояние', () => {
  for (const selector of ["$('#queue-start')", "$('#queue-clear')"]) {
    const handler = window(selector, 500);
    assert.ok(handler.includes('state.data.fetching = payload.fetching'), 'состояние не обновляется: ' + selector);
  }
});

test('P2.25: меню сбрасывает историю клавиш', () => {
  const menu = window("$('#menu-unread')?.addEventListener", 700);
  assert.ok(menu.includes('resetHistory();'), 'история не сбрасывается');
});

test('P2.25: patchCard заменяет битые превью', () => {
  const patch = window('function patchCard', 3000);
  assert.ok(patch.includes('fallbackThumbs(after);'), 'нет замены превью');
});

test('P2.25: импорт OPML проверяет ответ сервера', () => {
  const opml = window("$('#opml-file')", 1200);
  assert.ok(opml.includes('if (!res.ok)'), 'ответ не проверяется');
  assert.ok(opml.includes('throw new Error(reason)'), 'ошибка не сообщается');
});
