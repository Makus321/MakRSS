// P2.9: учёт трафика — размеры в кодировке, потоковые куски, запись без гонок.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { trackTraffic, flushTraffic } from '../lib/traffic.mjs';

/** Ответ-заглушка: считает вызовы write/end и умеет «завершиться». */
function fakeResponse() {
  const res = new EventEmitter();
  const written = [];
  res.write = (chunk, encoding, callback) => {
    written.push({ chunk, encoding });
    if (typeof encoding === 'function') encoding();
    else if (typeof callback === 'function') callback();
    return true;
  };
  res.end = (chunk, encoding, callback) => {
    if (chunk !== undefined) written.push({ chunk, encoding });
    if (typeof encoding === 'function') encoding();
    else if (typeof callback === 'function') callback();
    return res;
  };
  res.written = written;
  return res;
}

async function runOnce(dir, chunks, url = '/api/data') {
  const file = path.join(dir, 'traffic.json');
  const req = { method: 'GET', url };
  const res = fakeResponse();
  trackTraffic(req, res, file);
  for (const [chunk, encoding] of chunks) res.write(chunk, encoding);
  res.end();
  res.emit('finish');
  await flushTraffic();
  return JSON.parse(await readFile(file, 'utf8'));
}

test('P2.9: строка считается в своей кодировке, потоковые куски — тоже', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-traffic-'));
  try {
    const text = 'привет';                       // 12 байт в utf8, 6 в latin1
    const snapshot = await runOnce(dir, [
      [text, 'latin1'],
      [new Uint8Array([1, 2, 3, 4]), undefined],
      [Buffer.from('abc'), undefined],
    ]);
    const entry = snapshot.routes['GET /api/data'];
    assert.ok(entry, 'маршрут не учтён');
    // 6 (latin1) + 4 (Uint8Array) + 3 (Buffer)
    assert.equal(entry.bytes, 13, 'байты посчитаны неверно: ' + entry.bytes);
    assert.equal(entry.n, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('P2.9: вызов write(chunk, callback) не теряет данные', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-traffic-'));
  try {
    const snapshot = await runOnce(dir, [['abcd', undefined]], '/api/data?second');
    assert.equal(snapshot.routes['GET /api/data?second'].bytes, 4);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('P2.9: flushTraffic пишет файл сразу и атомарно', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-traffic-'));
  try {
    const file = path.join(dir, 'traffic.json');
    const res = fakeResponse();
    trackTraffic({ method: 'POST', url: '/api/read?ids&read' }, res, file);
    res.end('ok');
    res.emit('finish');
    assert.equal(await flushTraffic(), true, 'flushTraffic не записал файл');
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.ok(saved.routes['POST /api/read?ids&read'], 'маршрут с параметрами не сохранён');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('P2.9: неизвестный адрес считается как OTHER', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-traffic-'));
  try {
    const file = path.join(dir, 'traffic.json');
    const res = fakeResponse();
    trackTraffic({ method: 'GET', url: '/wp-login.php?x=1' }, res, file);
    res.end();
    res.emit('finish');
    await flushTraffic();
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.ok(saved.routes['GET OTHER'], 'мусорный адрес попал в отдельный ключ');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});