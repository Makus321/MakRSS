// Свой HTTP-клиент с привязкой к проверенному IP (P0.1: DNS rebinding).
//
// Тесты поднимают локальный сервер и подменяют проверку адресов на «разрешено
// всё»: цель — убедиться, что клиент ходит по IP из своего lookup, разбирает
// сжатие и редиректы и не пропускает приватные адреса.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { once } from 'node:events';
import { httpRequest, guardedFetch, pinnedLookup } from '../lib/http-client.mjs';
import { safeFetch, isBlockedAddress, SsrfError } from '../lib/net-guard.mjs';

const allowAll = () => false;      // ни один адрес не запрещён
const blockAll = () => true;       // запрещено всё

async function startServer() {
  const server = http.createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/final' });
      return res.end();
    }
    if (req.url === '/final') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('конец');
    }
    if (req.url === '/gzip') {
      const body = zlib.gzipSync(Buffer.from('сжатый ответ', 'utf8'));
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-encoding': 'gzip' });
      return res.end(body);
    }
    if (req.url === '/json') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true }));
    }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'x-test': 'yes' });
    res.end('привет');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}` };
}

test('клиент отдаёт тело, статус и заголовки как fetch', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const res = await httpRequest(`${base}/hello`, { isBlocked: allowAll });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-test'), 'yes');
  assert.equal(await res.text(), 'привет');
});

test('сжатый ответ распаковывается, content-encoding убирается', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const res = await httpRequest(`${base}/gzip`, { isBlocked: allowAll });
  assert.equal(res.headers.get('content-encoding'), null);
  assert.equal(await res.text(), 'сжатый ответ');
});

test('json разбирается', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const res = await httpRequest(`${base}/json`, { isBlocked: allowAll });
  assert.deepEqual(await res.json(), { ok: true });
});

test('запрещённый адрес не соединяется вовсе', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  await assert.rejects(
    () => httpRequest(`${base}/hello`, { isBlocked: blockAll }),
    (err) => err.code === 'SSRF',
  );
});

test('редирект проходится по шагам, адрес финальный известен', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const { response, finalUrl } = await guardedFetch(new URL(`${base}/redirect`), { timeoutMs: 5000 }, allowAll);
  assert.equal(response.status, 200);
  assert.equal(finalUrl, `${base}/final`);
  assert.equal(await response.text(), 'конец');
});

test('на каждом шаге редиректа адрес проверяется заново', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  await assert.rejects(
    () => guardedFetch(new URL(`${base}/redirect`), { timeoutMs: 5000 }, () => true),
    (err) => err.code === 'SSRF',
  );
});

test('safeFetch не ходит на localhost и в служебные адреса', async () => {
  for (const url of ['http://127.0.0.1:9/', 'http://localhost:9/', 'http://[::1]:9/', 'http://169.254.169.254/latest/meta-data/']) {
    await assert.rejects(() => safeFetch(url, { timeoutMs: 1000 }), SsrfError, url);
  }
});

test('safeFetch разрешает только http(s)', async () => {
  await assert.rejects(() => safeFetch('file:///etc/passwd'), SsrfError);
  await assert.rejects(() => safeFetch('ftp://example.com/'), SsrfError);
});

test('pinnedLookup проверяет все адреса имени, а не только первый', async () => {
  const lookup = pinnedLookup(isBlockedAddress);
  // localhost резолвится и в ::1, и в 127.0.0.1 — оба приватные, значит отказ.
  const err = await new Promise((resolve) => {
    lookup('localhost', { all: true }, (e) => resolve(e));
  });
  assert.ok(err, 'ожидалась ошибка SSRF');
  assert.equal(err.code, 'SSRF');
});

test('pinnedLookup отдаёт адрес и семейство для публичного имени', async () => {
  const lookup = pinnedLookup(() => false);
  const result = await new Promise((resolve, reject) => {
    lookup('example.com', {}, (err, address, family) => (err ? reject(err) : resolve({ address, family })));
  });
  assert.ok(result.address, 'адрес должен быть');
  assert.ok(result.family === 4 || result.family === 6);
});
