// Память кэша тел: бюджет по размеру JSON (а не по числу лент) и отпускание
// больших лент после паузы. Замер 15.12.2026: файл 33 МБ -> ~135 МБ heap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../lib/store.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function makeStore() {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-mem-'));
  const store = new Store(dir, () => {});
  await store.init();
  return { dir, store };
}

/** Пишет content/<id>.json напрямую: лента из одной статьи с текстом заданной длины. */
async function writeFeed(dir, id, textLength) {
  await mkdir(path.join(dir, 'content'), { recursive: true });
  const body = { [`${id}-item`]: { fullHtml: `<p>${'а'.repeat(textLength)}</p>` } };
  const raw = JSON.stringify(body);
  await writeFile(path.join(dir, 'content', `${id}.json`), raw, 'utf8');
  return raw.length;
}

test('бюджет кэша вытесняет старые ленты по размеру JSON, а не только по числу', async () => {
  const { dir, store } = await makeStore();
  try {
    store.maxOpenFeeds = 100;              // лимит по числу не мешает
    const size = await writeFeed(dir, 'a', 1500);
    await writeFeed(dir, 'b', 1500);
    await writeFeed(dir, 'c', 1500);
    store.cacheBudgetChars = size + 100;    // помещается только одна лента

    await store.body('a', 'a-item');
    assert.ok(store.openFeeds.has('a'));
    assert.equal(store.cacheChars, size, 'размер ленты учтён');

    await store.body('b', 'b-item');
    assert.ok(store.openFeeds.has('b'), 'новая лента в кэше');
    assert.ok(!store.openFeeds.has('a'), 'старая вытеснена бюджетом, хотя лимит по числу не достигнут');
    assert.ok(store.cacheChars <= store.cacheBudgetChars, 'бюджет соблюдён');

    // Прочитали «a» снова — вытеснилась «b» (LRU), данные не потерялись.
    const again = await store.body('a', 'a-item');
    assert.match(again.fullHtml, /аа/);
    assert.ok(store.openFeeds.has('a'));
    assert.ok(!store.openFeeds.has('b'));

    await store.body('c', 'c-item');
    assert.ok(store.cacheChars <= store.cacheBudgetChars);
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('маленькие ленты остаются в кэше: бюджет их не трогает', async () => {
  const { dir, store } = await makeStore();
  try {
    store.maxOpenFeeds = 100;
    store.cacheBudgetChars = 1024 * 1024;
    for (const id of ['a', 'b', 'c']) await writeFeed(dir, id, 20);
    for (const id of ['a', 'b', 'c']) await store.body(id, `${id}-item`);
    assert.equal(store.openFeeds.size, 3, 'три маленькие ленты должны поместиться');
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('большая лента отпускается после паузы, маленькая остаётся', async () => {
  const { dir, store } = await makeStore();
  try {
    store.maxOpenFeeds = 100;
    store.cacheBudgetChars = 1024 * 1024;
    store.bigFeedChars = 500;
    store.bigFeedLingerMs = 120;
    await writeFeed(dir, 'big', 2000);
    await writeFeed(dir, 'small', 20);

    await store.body('big', 'big-item');
    await store.body('small', 'small-item');
    assert.ok(store.openFeeds.has('big'), 'пока запрос идёт, лента в кэше');

    await sleep(250);
    assert.ok(!store.openFeeds.has('big'), 'большую ленту отпустили после паузы');
    assert.ok(store.openFeeds.has('small'), 'маленькую ленту не трогаем');
    assert.equal(store.cacheChars, (await readFile(path.join(dir, 'content', 'small.json'), 'utf8')).length);

    // После вытеснения читается снова с диска — данные на месте.
    const back = await store.body('big', 'big-item');
    assert.match(back.fullHtml, /аа/);
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('обращение к большой ленте продлевает её жизнь в кэше', async () => {
  const { dir, store } = await makeStore();
  try {
    store.bigFeedChars = 500;
    store.bigFeedLingerMs = 200;
    await writeFeed(dir, 'big', 2000);
    await store.body('big', 'big-item');
    await sleep(120);
    await store.body('big', 'big-item');   // таймер должен перезапуститься
    await sleep(120);
    assert.ok(store.openFeeds.has('big'), 'через 240 мс без обращения таймер ещё не истёк');
    await sleep(200);
    assert.ok(!store.openFeeds.has('big'), 'после паузы отпущена');
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('большая лента с несохранёнными правками сохраняется перед вытеснением', async () => {
  const { dir, store } = await makeStore();
  try {
    store.bigFeedChars = 500;
    store.bigFeedLingerMs = 120;
    const size = await writeFeed(dir, 'big', 2000);
    assert.ok(size >= 500);
    await store.setBody('big', 'big-item', { fullHtml: `<p>${'б'.repeat(2000)}</p>` });
    assert.ok(store.dirtyFeeds.has('big'), 'правка ждёт отложенной записи');

    await sleep(300);
    assert.ok(!store.openFeeds.has('big'), 'лента отпущена после паузы');
    const saved = JSON.parse(await readFile(path.join(dir, 'content', 'big.json'), 'utf8'));
    assert.match(saved['big-item'].fullHtml, /бб/, 'правка не потерялась: сохранена перед вытеснением');
    assert.equal(store.dirtyFeeds.has('big'), false);
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('умолчания: бюджет 24 МБ JSON и порог большой ленты 12 МБ', async () => {
  const { dir, store } = await makeStore();
  try {
    assert.equal(store.cacheBudgetChars, 24 * 1024 * 1024);
    assert.equal(store.bigFeedChars, 12 * 1024 * 1024);
    assert.equal(store.bigFeedLingerMs, 15000);
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
