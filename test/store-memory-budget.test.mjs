// Память кэша тел: бюджет по размеру JSON (а не по числу лент) и отпускание
// больших лент после паузы. Замер 15.12.2026: файл 33 МБ -> ~135 МБ heap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('большая лента не вытесняется загрузкой маленьких (нет качелей 22.12)', async () => {
  const { dir, store } = await makeStore();
  try {
    store.maxOpenFeeds = 100;
    store.cacheBudgetChars = 500;
    store.bigFeedChars = 400;
    store.bigFeedLingerMs = 60000;
    await writeFeed(dir, 'big', 1500);
    await writeFeed(dir, 's1', 100);
    await writeFeed(dir, 's2', 100);

    await store.body('big', 'big-item');
    assert.ok(store.openFeeds.has('big'));
    // Каждая загрузка маленькой ленты раньше выкидывала большую (с записью 55 МБ).
    await store.body('s1', 's1-item');
    await store.body('s2', 's2-item');
    assert.ok(store.openFeeds.has('big'), 'большая лента должна остаться в кэше');
    assert.ok(store.openFeeds.has('s1') && store.openFeeds.has('s2'), 'маленькие ленты помещаются в свой бюджет');
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('маленькие ленты рядом с большой по-прежнему вытесняются по бюджету', async () => {
  const { dir, store } = await makeStore();
  try {
    store.maxOpenFeeds = 100;
    store.cacheBudgetChars = 500;
    store.bigFeedChars = 400;
    store.bigFeedLingerMs = 60000;
    await writeFeed(dir, 'big', 1500);
    await writeFeed(dir, 's1', 300);
    await writeFeed(dir, 's2', 300);

    await store.body('big', 'big-item');
    await store.body('s1', 's1-item');
    assert.ok(store.openFeeds.has('s1'));
    await store.body('s2', 's2-item');
    assert.ok(store.openFeeds.has('s2'));
    assert.ok(!store.openFeeds.has('s1'), 'старая маленькая лента вытеснена бюджетом');
    assert.ok(store.openFeeds.has('big'), 'большая лента не тронута');
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('параллельные flushFeed не накладываются: лента сохраняется, файл цел', async () => {
  const { dir, store } = await makeStore();
  try {
    await writeFeed(dir, 'f', 20);
    await store.body('f', 'f-item');
    await store.setBody('f', 'f-item', { fullHtml: '<p>Новый текст</p>' });
    await Promise.all([store.flushFeed('f'), store.flushFeed('f'), store.flushFeed('f')]);
    const saved = JSON.parse(await readFile(path.join(dir, 'content', 'f.json'), 'utf8'));
    assert.equal(saved['f-item'].fullHtml, '<p>Новый текст</p>');
    assert.equal(store.dirtyFeeds.has('f'), false, 'после flush лента не грязная');
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('записи ленты сериализованы (защита от самоподдерживающегося цикла сохранений)', () => {
  const src = readFileSync(new URL('../lib/store.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('this.feedSaves = new Map()'), 'нет очереди записей по ленте');
  assert.ok(src.includes('while (this.feedSaves.has(feedId))'), 'нет ожидания чужой записи');
  assert.ok(src.includes('async #saveFeedNow(feedId, drop = false)'), 'тело записи не вынесено');
});
