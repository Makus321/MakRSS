// HTTP/2 включён в самом Node-сервере (haproxy прокидывает TCP как есть).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');

test('TLS-сервер отдаёт HTTP/2 и остаётся совместимым с HTTP/1.1', () => {
  assert.ok(server.includes("from 'node:http2'"), 'не подключён модуль http2');
  assert.ok(server.includes('createH2Server({ allowHTTP1: true'), 'нет allowHTTP1 — старые клиенты отвалились бы');
  assert.ok(server.includes('const httpsServer = HTTPS_ENABLED'), 'HTTPS-сервер не создаётся условно');
});

test('поток событий не отправляет запрещённый в h2 заголовок connection', () => {
  const block = server.slice(server.indexOf('const sseHeaders = {'), server.indexOf('subscribe(watcher, res);'));
  assert.ok(block.includes("'content-type': 'text/event-stream"), 'нет заголовка потока');
  assert.ok(block.includes('if (Number(req.httpVersionMajor) < 2) sseHeaders.connection'), 'connection ставится и для h2');
  // Именно объект, а не литерал в writeHead: иначе заголовок не убрать условно.
  assert.ok(!/res\.writeHead\(200, \{[^}]*connection:/.test(server), 'connection остался в литерале');
});

test('HTTPS определяется и по версии протокола', () => {
  assert.ok(server.includes('if (Number(req.httpVersionMajor) >= 2) return true;'), 'h2 не считается https');
  assert.ok(server.includes('req.socket?.encrypted'), 'проверка TLS-сокета потерялась');
});
