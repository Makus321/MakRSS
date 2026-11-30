// Тест правила переноса пометок витрины «Читают сейчас».
// Раньше здесь лежала КОПИЯ правила из reader-core, и тест мог проходить даже
// если рабочий код сломан. Теперь проверяется настоящая функция.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeMostReading, HABR_NOW_KEEP_META } from '../lib/habr-now.mjs';

test('пометки переживают ротацию, новые статьи приходят чистыми', () => {
  const prev = [
    { id: 'a', title: 'Старая A', commentsCount: 10, commentsSeenCount: 10, commentsSeenMaxId: 55, hasFull: true },
    { id: 'b', title: 'Уйдёт', commentsCount: 3, commentsSeenCount: 3, commentsSeenMaxId: 7 },
  ];
  const fresh = [
    { id: 'a', title: 'Старая A', commentsCount: 14 },
    { id: 'c', title: 'Новая C', commentsCount: 1 },
  ];
  const merged = mergeMostReading(prev, fresh);
  const a = merged.find((item) => item.id === 'a');
  const c = merged.find((item) => item.id === 'c');
  assert.equal(a.commentsCount, 14, 'счётчик берём свежий');
  assert.equal(a.commentsSeenCount, 10, 'отметка просмотра сохранилась');
  assert.equal(a.commentsSeenMaxId, 55);
  assert.equal(a.hasFull, true);
  assert.equal(c.commentsSeenCount, undefined, 'у новой статьи отметок нет');
  assert.equal(merged.length, 2);
});

test('пометки исчезнувшей статьи не переносятся', () => {
  const prev = [{ id: 'gone', commentsSeenCount: 5, commentsSeenMaxId: 9 }];
  const fresh = [{ id: 'new', title: 'Новая' }];
  const merged = mergeMostReading(prev, fresh);
  assert.equal(merged[0].commentsSeenCount, undefined);
  assert.equal(merged.length, 1);
});

test('список пометок не пустой и читается кодом', () => {
  assert.ok(HABR_NOW_KEEP_META.includes('commentsSeenMaxId'));
  assert.ok(HABR_NOW_KEEP_META.includes('hasFull'));
});

test('пустые входы не ломают перенос', () => {
  assert.deepEqual(mergeMostReading([], []), []);
  assert.deepEqual(mergeMostReading(null, [{ id: 'x' }]), [{ id: 'x' }]);
  assert.deepEqual(mergeMostReading([{ id: 'x', hasFull: true }], null), []);
});