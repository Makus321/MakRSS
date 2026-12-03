// P2.21: разбор витрины — hubs, числовые id, копия кэша.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMostReading, cachedMostReading, articleItem } from '../lib/habr-now.mjs';

const payload = {
  articleIds: ['1114884', 'abc', null, '1115054'],
  articleRefs: {
    1114884: {
      titleHtml: 'Жизнь после удалёнки',
      leadData: { imageUrl: 'https://pics.example.com/a.jpg', textHtml: '<p>Лид</p>' },
      statistics: { readingCount: 1200, readers: 5, commentsCount: 8 },
      hubs: [{ alias: 'it' }, { alias: 'management' }],
      timePublished: '2026-12-01T10:00:00Z',
    },
    1115054: {
      titleHtml: 'IT, каким мы его знали',
      statistics: { readingCount: 900, readers: 3 },
      hubs: { alias: 'it' },
    },
  },
};

test('P2.21: статьи с нечисловым id не попадают в список', () => {
  const items = parseMostReading(JSON.stringify(payload));
  assert.deepEqual(items.map((i) => i.id), ['habr-now-1114884', 'habr-now-1115054']);
  for (const item of items) assert.match(item.link, /^https:\/\/habr\.com\/ru\/articles\/\d+\/$/);
});

test('P2.21: hubs объектом не роняет разбор', () => {
  const items = parseMostReading(JSON.stringify(payload));
  const second = items.find((i) => i.id === 'habr-now-1115054');
  assert.deepEqual(second.categories, [], 'из объекта сделали категории');
  assert.deepEqual(items[0].categories, ['it', 'management']);
});

test('P2.21: счётчики переносятся', () => {
  const items = parseMostReading(JSON.stringify(payload));
  assert.equal(items[0].readers, 1200);
  assert.equal(items[0].currentlyReading, 5);
  assert.equal(items[0].commentsCount, 8);
});

test('P2.21: кэш отдаётся копией без незавершённого запроса', () => {
  const snapshot = cachedMostReading();
  assert.ok(!('inFlight' in snapshot), 'наружу ушёл промис запроса');
  assert.ok(Array.isArray(snapshot.items));
  snapshot.items.push({ id: 'x' });
  assert.ok(!cachedMostReading().items.some((i) => i.id === 'x'), 'копия делит массив с кэшем');
});

test('P2.21: без hubs и статистики статья всё равно собирается', () => {
  const item = articleItem('42', { titleHtml: 'Заголовок' });
  assert.equal(item.id, 'habr-now-42');
  assert.deepEqual(item.categories, []);
  assert.equal(item.readers, undefined);
});