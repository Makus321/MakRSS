// Волна 2: гонки Store (P1.6, P1.7, P1.8).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../lib/store.mjs';

async function makeStore() {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-race-'));
  const store = new Store(dir, () => {});
  await store.init();
  return { dir, store };
}

const contentFile = (dir, feedId) => path.join(dir, 'content', `${feedId}.json`);
const readBodies = async (dir, feedId) => JSON.parse(await readFile(contentFile(dir, feedId), 'utf8'));

test('P1.6: тело, добавленное во время записи, не теряется', async () => {
  const { dir, store } = await makeStore();
  try {
    // Объёмные тела, чтобы запись шла заметное время, и параллельные добавления.
    const big = 'x'.repeat(200_000);
    await store.setBody('feed-r', 'item-1', { content: big });
    await Promise.all([
      store.flushFeed('feed-r'),
      store.setBody('feed-r', 'item-2', { content: big }),
      store.setBody('feed-r', 'item-3', { content: big }),
    ]);
    await store.flush();
    const saved = await readBodies(dir, 'feed-r');
    for (const id of ['item-1', 'item-2', 'item-3']) {
      assert.ok(saved[id], `тело ${id} потерялось`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('P1.7: pruneContent не затирает параллельно добавленное тело', async () => {
  const { dir, store } = await makeStore();
  try {
    await store.setBody('feed-p', 'old', { content: 'старое' });
    await store.flush();
    await Promise.all([
      store.setBody('feed-p', 'fresh', { content: 'новое' }),
      store.pruneContent('feed-p', new Set(['fresh'])),
    ]);
    await store.flush();
    const saved = await readBodies(dir, 'feed-p');
    assert.ok(saved.fresh, 'новое тело потерялось при чистке');
    assert.equal(saved.old, undefined, 'старое тело не вычищено');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('P1.8: битый файл тел откладывается, а не затирается и не блокирует ленту', async () => {
  // Раньше битый JSON бросал ошибку навсегда: статьи этой ленты не открывались,
  // и тексты нельзя было скачать заново. Теперь файл уводится в сторону
  // (.broken-<время>), а лента начинается с чистого набора тел.
  const { dir, store } = await makeStore();
  try {
    await mkdir(path.join(dir, 'content'), { recursive: true });
    const broken = '{ это не json';
    await writeFile(contentFile(dir, 'feed-b'), broken, 'utf8');
    await store.setBody('feed-b', 'item-1', { content: 'текст' });
    await store.flushFeed('feed-b');

    const entries = await readdir(path.join(dir, 'content'));
    const quarantined = entries.find((name) => name.startsWith('feed-b.json.broken-'));
    assert.ok(quarantined, 'битый файл не сохранён для разбора: ' + entries.join(', '));
    const savedBroken = await readFile(path.join(dir, 'content', quarantined), 'utf8');
    assert.equal(savedBroken, broken, 'содержимое битого файла потерялось');

    const fresh = JSON.parse(await readFile(contentFile(dir, 'feed-b'), 'utf8'));
    assert.equal(fresh['item-1'].content, 'текст', 'новое тело не записалось');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});