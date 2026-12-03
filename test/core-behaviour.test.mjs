// P3.9: поведенческие тесты ядра — ядро поднимается по-настоящему, с временным
// каталогом данных, и отвечает на запросы через handleRequest. Прежние тесты
// проверяли только текст исходников.
//
// Ленты заранее кладём на диск: так проверяется путь «хранилище → ядро → API»
// без обращения к чужим сайтам (ядро намеренно не пускает запросы в локальную сеть).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, readFile, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCore } from '../reader-core.mjs';

/** Убирает временный каталог: на Windows он бывает занят хранилищем ещё миг. */
async function dropDir(dir) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try { await rm(dir, { recursive: true, force: true }); return; }
    catch { await new Promise((done) => setTimeout(done, 120)); }
  }
}

const FEED_ID = 'feedtest0001';
const ITEM_ONE = 'itemone00000001';
const ITEM_TWO = 'itemtwo00000002';

/** Состояние с одной лентой и двумя статьями, тела — в content/. */
async function seed(dir) {
  const now = new Date().toISOString();
  const state = {
    version: 2,
    folders: [],
    feeds: [{
      id: FEED_ID,
      title: 'Тестовая лента',
      url: 'https://example.com/feed.xml',
      siteUrl: 'https://example.com/',
      folderId: null,
      order: 0,
      addedAt: now,
      lastFetched: now,
      parserVersion: 1,
    }],
    items: {
      [FEED_ID]: [
        { id: ITEM_ONE, title: 'Первая статья', link: 'https://example.com/one', addedAt: now, publishedAt: now, excerpt: 'первая' },
        { id: ITEM_TWO, title: 'Вторая статья', link: 'https://example.com/two', addedAt: now, publishedAt: now, excerpt: 'вторая' },
      ],
    },
    read: {},
    starred: {},
    lastRefresh: now,
    revision: 5,
  };
  await mkdir(path.join(dir, 'content'), { recursive: true });
  await writeFile(path.join(dir, 'state.json'), JSON.stringify(state), 'utf8');
  await writeFile(path.join(dir, 'content', `${FEED_ID}.json`), JSON.stringify({
    [ITEM_ONE]: { content: '<p>Текст первой статьи.</p>' },
    [ITEM_TWO]: { content: '<p>Текст второй статьи.</p>' },
  }), 'utf8');
}

/** Ядро за обычным http-сервером: запросы идут тем же путём, что и в бою. */
async function startCore(dataDir) {
  const core = createCore();
  await core.init({ dataDir, login: 'test', apiKey: 'k'.repeat(32), secret: 's'.repeat(32), tag: '[test]' });
  const server = createServer((req, res) => { core.handleRequest(req, res, { authenticated: true }); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { core, server, base: `http://127.0.0.1:${server.address().port}` };
}

async function stopAll(core, server, dir) {
  await new Promise((done) => server.close(done));
  await core.shutdown?.();
  core.stop?.();
  await new Promise((done) => setTimeout(done, 200));
  await dropDir(dir);
}

const call = async (base, route, body) => {
  const res = await fetch(base + route, body === undefined ? {} : {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* не JSON */ }
  return { status: res.status, json, text };
};

/** Тест не должен ходить в интернет — только на localhost. */
function blockNetwork() {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => (String(url).includes('127.0.0.1')
    ? realFetch(url, init)
    : Promise.reject(new Error('сеть в тесте запрещена')));
  return () => { globalThis.fetch = realFetch; };
}

test('P3.9: ядро читает состояние с диска и отдаёт статьи', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-core-'));
  await seed(dir);
  const restore = blockNetwork();
  const { core, server, base } = await startCore(dir);
  try {
    const data = await call(base, '/api/data');
    assert.equal(data.status, 200, 'нет ответа /api/data');
    assert.equal(data.json.feeds.length, 1, 'лента с диска не подхвачена');
    assert.equal(data.json.feeds[0].title, 'Тестовая лента', 'заголовок ленты не прочитан');
    assert.equal(data.json.items.length, 2, 'статьи с диска не подхвачены');
    assert.equal(data.json.counts.unread, 2, 'непрочитанных должно быть 2');

    const item = await call(base, '/api/item?id=' + ITEM_ONE);
    assert.equal(item.status, 200, 'статья не найдена');
    assert.equal(item.json.item.title, 'Первая статья');
    assert.match(item.json.item.content ?? '', /Текст первой статьи/, 'тело статьи не отдано');
  } finally {
    restore();
    await stopAll(core, server, dir);
  }
});

test('P3.9: прочитано и избранное меняются через API и сохраняются', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-core-'));
  await seed(dir);
  const restore = blockNetwork();
  const { core, server, base } = await startCore(dir);
  try {
    const read = await call(base, '/api/read', { ids: [ITEM_ONE], read: true });
    assert.equal(read.status, 200);
    const afterRead = await call(base, '/api/data');
    assert.equal(afterRead.json.counts.unread, 1, 'отметка о прочтении не сработала');

    const star = await call(base, '/api/star', { id: ITEM_ONE, starred: true });
    assert.equal(star.status, 200);
    const afterStar = await call(base, '/api/data');
    assert.equal(afterStar.json.counts.starred, 1, 'избранное не учтено');

    // Отметки должны попасть на диск, а не остаться в памяти.
    await new Promise((done) => setTimeout(done, 700));
    const state = JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8'));
    assert.ok(Number.isFinite(state.read[ITEM_ONE]), 'прочтение не сохранено на диск');
    assert.ok(Number.isFinite(state.starred[ITEM_ONE]), 'избранное не сохранено на диск');
  } finally {
    restore();
    await stopAll(core, server, dir);
  }
});

test('P3.9: папки создаются и попадают в состояние', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-core-'));
  await seed(dir);
  const restore = blockNetwork();
  const { core, server, base } = await startCore(dir);
  try {
    const folder = await call(base, '/api/folders', { name: 'Проверка' });
    assert.equal(folder.status, 200, 'папка не создана: ' + folder.text.slice(0, 160));
    const data = await call(base, '/api/data');
    assert.ok(data.json.folders.some((row) => row.name === 'Проверка'), 'папки нет в ответе');

    // Запись состояния отложенная: ждём, пока она дойдёт до диска.
    await new Promise((done) => setTimeout(done, 700));
    const state = JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8'));
    assert.ok(state.folders.some((row) => row.name === 'Проверка'), 'папка не сохранена на диск');
  } finally {
    restore();
    await stopAll(core, server, dir);
  }
});

test('P3.9: удаление ленты убирает её статьи', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-core-'));
  await seed(dir);
  const restore = blockNetwork();
  const { core, server, base } = await startCore(dir);
  try {
    const removed = await call(base, '/api/feeds/remove', { id: FEED_ID });
    assert.equal(removed.status, 200, 'лента не удалена: ' + removed.text.slice(0, 160));
    const data = await call(base, '/api/data');
    assert.equal(data.json.feeds.length, 0, 'лента осталась в ответе');
    assert.equal(data.json.items.length, 0, 'статьи удалённой ленты остались');
  } finally {
    restore();
    await stopAll(core, server, dir);
  }
});

test('P3.9: неизвестный маршрут отвечает 404, битый JSON — 400', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-core-'));
  await seed(dir);
  const restore = blockNetwork();
  const { core, server, base } = await startCore(dir);
  try {
    const unknown = await call(base, '/api/такого-нет');
    assert.equal(unknown.status, 404, 'ожидался 404');
    const bad = await fetch(base + '/api/read', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{битый',
    });
    assert.equal(bad.status, 400, 'битый JSON должен давать 400');
  } finally {
    restore();
    await stopAll(core, server, dir);
  }
});
