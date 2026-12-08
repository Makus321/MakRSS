// Инцидент 08.12.2026: сайт отдал недописанный gzip, поток Gunzip выбросил
// «Unhandled 'error' event», и служба упала (потом её добил StartLimitBurst).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import zlib from 'node:zlib';
import { httpRequest } from '../lib/http-client.mjs';

/** Локальный сервер, который отдаёт заданное тело с указанным content-encoding. */
async function serve(bodyFor) {
  const server = createServer((req, res) => {
    const { headers, body } = bodyFor();
    res.writeHead(200, headers);
    res.end(body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { server, url: `http://127.0.0.1:${server.address().port}/feed.xml` };
}

const allowAll = () => false;   // isBlocked: ничего не блокируем

test('обрезанный gzip не роняет процесс, а отдаёт ошибку чтения', async () => {
  const full = zlib.gzipSync(Buffer.from('<rss><channel><title>Проба</title></channel></rss>'));
  const { server, url } = await serve(() => ({
    headers: { 'content-type': 'application/rss+xml', 'content-encoding': 'gzip' },
    body: full.subarray(0, Math.max(2, full.length - 12)),   // тело недописано
  }));
  try {
    const response = await httpRequest(url, { isBlocked: allowAll });
    assert.equal(response.status, 200);
    // Чтение обязано завершиться ошибкой, а не падением процесса.
    await assert.rejects(async () => { await response.text(); });
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test('целый gzip по-прежнему распаковывается', async () => {
  const text = '<rss><channel><title>Проба</title></channel></rss>';
  const { server, url } = await serve(() => ({
    headers: { 'content-type': 'application/rss+xml', 'content-encoding': 'gzip' },
    body: zlib.gzipSync(Buffer.from(text)),
  }));
  try {
    const response = await httpRequest(url, { isBlocked: allowAll });
    assert.equal(await response.text(), text);
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test('обрезанный deflate и brotli тоже не роняют процесс', async () => {
  for (const encoding of ['deflate', 'br']) {
    const full = encoding === 'br'
      ? zlib.brotliCompressSync(Buffer.from('тело ответа для проверки распаковки'))
      : zlib.deflateSync(Buffer.from('тело ответа для проверки распаковки'));
    const { server, url } = await serve(() => ({
      headers: { 'content-type': 'text/plain', 'content-encoding': encoding },
      body: full.subarray(0, Math.max(2, full.length - 6)),
    }));
    try {
      const response = await httpRequest(url, { isBlocked: allowAll });
      await assert.rejects(async () => { await response.text(); });
    } finally {
      await new Promise((done) => server.close(done));
    }
  }
});

test('ошибка распаковки не оставляет «висящих» обработчиков', async () => {
  // Если бы поток не закрывался, следующий запрос к тому же серверу завис бы.
  const full = zlib.gzipSync(Buffer.from('данные'));
  let call = 0;
  const { server, url } = await serve(() => {
    call += 1;
    return {
      headers: { 'content-type': 'text/plain', 'content-encoding': 'gzip' },
      body: call === 1 ? full.subarray(0, 4) : full,
    };
  });
  try {
    const broken = await httpRequest(url, { isBlocked: allowAll });
    await assert.rejects(async () => { await broken.text(); });
    const good = await httpRequest(url, { isBlocked: allowAll });
    assert.equal(await good.text(), 'данные');
  } finally {
    await new Promise((done) => server.close(done));
  }
});
