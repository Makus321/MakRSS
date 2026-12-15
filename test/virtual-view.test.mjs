// Витрина «Читают сейчас» = ровно 10 статей с сервера.
// Ни отметки о прочтении, ни «удержанные» карточки, ни снимок на состав не влияют.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

const between = (start, end) => {
  const from = app.indexOf(start);
  assert.ok(from >= 0, 'не найдено: ' + start);
  return app.slice(from, app.indexOf(end, from));
};

test('витрина берёт состав прямо из данных, без снимка и удержаний', () => {
  const fn = between('function visibleItems() {', '  const all = itemsOfView();');
  assert.ok(fn.includes('if (virtualFeedView()) return sortViewItems(itemsOfView());'),
    'витрина не берёт список напрямую из данных');
  // Снимок и прочитанные копии должны быть недостижимы для витрины.
  assert.ok(!fn.includes('keepReadVisible'), 'прочитанные копии попадают в витрину');
});

test('в itemsOfView нет добавления удержанных статей витрины', () => {
  const fn = between('function itemsOfView()', 'function visibleItems()');
  assert.ok(!fn.includes('heldItems'), 'удержанные снова подмешиваются в витрину');
});

test('rememberData не копит удержанные для витрины', () => {
  const fn = between('const rememberData = ', 'const applyPayload =');
  assert.ok(!fn.includes('heldItems.set('), 'удержанные снова пополняются при приходе данных');
  assert.ok(fn.includes('if (virtualFeedView()) heldItems.clear();'), 'старые удержанные не чистятся');
});

test('отметка о прочтении не удерживает карточку в витрине', () => {
  const fn = between('async function markRead(', 'savePendingReads');   // блок до сохранения
  assert.ok(fn.includes('const keepVisible = !virtualFeedView();'),
    'markRead не различает витрину и обычную ленту');
  assert.ok(fn.includes('if (read && keepVisible)'), 'в витрине остаются прочитанные копии');
});

test('режим «только непрочитанные» для витрины выключен', () => {
  const fn = between('function unreadModeFor(', 'function passesFeedFilters');
  assert.ok(fn.includes('if (feedById(view.id)?.virtual) return false;'),
    'прочитанные фильтруются из витрины');
});
