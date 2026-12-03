// P2.26: свайпы с ограждениями и порядок в CSS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const css = readFileSync(path.join(ROOT, 'public/style.css'), 'utf8');

const window = (from, length) => {
  const start = app.indexOf(from);
  assert.ok(start > 0, 'не найден фрагмент: ' + from);
  return app.slice(start, start + length);
};

test('P2.26: свайп не срабатывает в модалках, коде и полях ввода', () => {
  const swipe = window("document.addEventListener('touchstart'", 2000);
  assert.ok(swipe.includes('swipeIgnored(event.target)'), 'нет проверки цели жеста');
  const guard = app.slice(app.indexOf('const swipeIgnored'), app.indexOf('const swipeIgnored') + 500);
  for (const part of ['.modal', '#login-modal', '.lightbox', 'pre', 'code', 'input', 'textarea', 'select']) {
    assert.ok(guard.includes(part), 'не исключено: ' + part);
  }
});

test('P2.26: отменённый жест сбрасывает отслеживание', () => {
  assert.ok(app.includes("document.addEventListener('touchcancel'"), 'нет touchcancel');
  const cancel = app.slice(app.indexOf("document.addEventListener('touchcancel'"), app.indexOf("document.addEventListener('touchcancel'") + 160);
  assert.ok(cancel.includes('tracking = false'), 'состояние не сбрасывается');
});

test('P2.26: узкая шапка окна размечена сеткой, а не flex', () => {
  // Берём последний такой блок: выше есть другие правила для узких экранов.
  const narrow = css.slice(css.lastIndexOf('@media (max-width: 560px)'));
  const head = narrow.slice(narrow.indexOf('.modal-head {'), narrow.indexOf('.modal-head {') + 260);
  assert.ok(head.includes('grid-template-columns: minmax(0, 1fr)'), 'нет сетки для шапки');
  assert.ok(!head.includes('flex-wrap'), 'на grid-контейнере остались flex-правила');
  const actions = narrow.slice(narrow.indexOf('.modal-head .head-actions'), narrow.indexOf('.modal-head .head-actions') + 220);
  assert.ok(actions.includes('grid-column: 1'), 'кнопки не поставлены в сетку');
});

test('P2.26: кнопки действий используют общий селектор', () => {
  assert.ok(css.includes('.a-actions .icon-btn'), 'нет общего селектора для кнопок');
  assert.ok(!css.includes('.a-actions a.icon-btn'), 'остался селектор только для ссылок');
});

test('P2.26: отступ под кнопки берётся из переменной', () => {
  assert.ok(css.includes('--actions-gap: 46px'), 'нет переменной отступа');
  assert.ok(css.includes('padding: 9px var(--actions-gap) 9px 12px'), 'отступ не использует переменную');
});
