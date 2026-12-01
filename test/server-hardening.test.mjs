// Волна 3, часть 2: P1.14–P1.16, P1.20–P1.22 (проверки статические).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const core = read('reader-core.mjs');
const server = read('server.mjs');

test('P1.14: непрочитанное тело ответа отменяется', () => {
  assert.ok(core.includes('const dropBody = (response) =>'), 'нет помощника dropBody');
  const calls = (core.match(/dropBody\(response\)/g) ?? []).length;
  assert.ok(calls >= 4, 'dropBody вызывается всего ' + calls + ' раз');
  assert.ok(read('lib/habr-now.mjs').includes('response.body?.cancel?.()'), 'витрина не отменяет тело');
});

test('P1.15: у видео таймаут только на заголовки и нет текста в потоке', () => {
  const start = core.indexOf('async function serveVideo');
  const body = core.slice(start, core.indexOf('/**', start + 200));
  assert.ok(body.includes('headerTimeout'), 'нет отдельного таймаута на заголовки');
  assert.ok(body.includes('clearTimeout(headerTimer)'), 'таймаут не снимается');
  assert.ok(body.includes('if (res.headersSent) { res.destroy(); return; }'), 'текст ошибки может попасть в поток');
  assert.ok(!body.includes('AbortSignal.timeout(20_000)]'), 'таймаут снова висит на всём запросе');
});

test('P1.16: чтение тела не зависает и не дочитывает лишнее', () => {
  for (const [name, text] of [['reader-core.mjs', core], ['server.mjs', server]]) {
    const start = text.indexOf('function read' + (name === 'server.mjs' ? 'RawBody' : 'Body'));
    assert.ok(start > 0, name + ': нет функции чтения тела');
    const body = text.slice(start, start + 2600);
    assert.ok(body.includes("req.on('aborted'"), name + ': нет обработки обрыва');
    assert.ok(body.includes('settled'), name + ': нет защиты от двойного завершения');
    assert.ok(body.includes('req.destroy()'), name + ': соединение не рвётся при переполнении');
  }
});

test('P1.20: импорт OPML ограничен по числу подписок', () => {
  assert.ok(core.includes('const OPML_MAX_ENTRIES = 500;'), 'нет предела');
  assert.ok(core.includes('entries.length > OPML_MAX_ENTRIES'), 'предел не проверяется');
});

test('P1.21: SSE не копит мёртвые подписки и не запускается дважды', () => {
  assert.ok(server.includes('if (res.destroyed || res.writableEnded) return;'), 'subscribe не проверяет закрытие');
  assert.ok(server.includes('let pushInFlight = false;'), 'нет флага прохода');
  assert.ok(server.includes('if (!set.size) { subscribers.delete(userId); revisions.delete(userId); }'), 'мёртвые подписки не удаляются');
});

test('P1.22: остановка закрывает серверы и не повторяется', () => {
  assert.ok(server.includes('let shuttingDown = false;'), 'нет флага остановки');
  assert.ok(server.includes('server.close(() => resolve())'), 'HTTP-сервер не закрывается');
  assert.ok(server.includes('httpsServer ? new Promise((resolve) => httpsServer.close'), 'HTTPS-сервер не закрывается');
});