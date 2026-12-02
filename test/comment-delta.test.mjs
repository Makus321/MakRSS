// «+N» у счётчика: у открытой статьи — по реальным новым комментариям.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const fn = (() => {
  const start = app.indexOf('function commentDelta(item)');
  assert.ok(start > 0, 'не найдена commentDelta');
  return app.slice(start, app.indexOf('\n}', start));
})();

test('у загруженных комментариев «+N» считается по newIds', () => {
  assert.ok(fn.includes('state.comments.get(item.id)'), 'не учитывается загруженный список');
  assert.ok(fn.includes('(loaded.newIds ?? []).length'), 'число новых берётся не из newIds');
  assert.ok(fn.indexOf('loaded.newIds') < fn.indexOf('commentsSeenCount'),
    'сначала должна идти проверка реальных новых');
});

test('без загруженных комментариев остаётся оценка по счётчикам', () => {
  assert.ok(fn.includes('total - seen'), 'пропала оценка по разнице счётчиков');
  assert.ok(fn.includes('seen <= 0'), 'нет защиты от нулевой отметки');
});

test('счётчик выравнивается, когда новых нет и догрузки не осталось', () => {
  const start = app.indexOf('Новых по id нет, а счётчик сайта больше');
  const block = app.slice(start, start + 1400);
  assert.ok(block.includes('noMorePages'), 'нет проверки «страниц больше нет»');
  assert.ok(block.includes('refreshCommentChip(id)'), 'значок не обновляется после выравнивания');
  assert.ok(!block.includes('seenMax >= shownMax'), 'осталась зависимость от отметки по id');
});