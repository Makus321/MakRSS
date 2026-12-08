// Инцидент 08.12.2026: падение службы на недописанном gzip и страховки вокруг него.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const httpClient = read('lib/http-client.mjs');
const server = read('server.mjs');
const core = read('reader-core.mjs');

test('ошибка распаковки не уходит в event loop без обработчика', () => {
  assert.ok(httpClient.includes('function pipeDecoded(source, decoder)'), 'нет общей обёртки распаковки');
  const fn = httpClient.slice(httpClient.indexOf('function pipeDecoded'), httpClient.indexOf('function decodedBody'));
  assert.ok(fn.includes("source.on('error'"), 'ошибка источника не перехватывается');
  assert.ok(fn.includes("decoder.on('error'"), 'ошибка распаковщика не перехватывается');
  // Все три кодека должны идти через обёртку.
  const decoded = httpClient.slice(httpClient.indexOf('function decodedBody'), httpClient.indexOf('function toHeaders'));
  assert.equal((decoded.match(/pipeDecoded\(/g) ?? []).length, 3, 'часть кодеков подключена напрямую');
});

test('обрыв ответа объясняется по-человечески', () => {
  assert.ok(core.includes('ответ оборвался'), 'нет понятного сообщения об обрыве');
  assert.ok(core.includes('catch (readErr)'), 'ошибка чтения тела не перехватывается');
});

test('фатальные ошибки сохраняют состояние перед выходом', () => {
  assert.ok(server.includes("process.on('uncaughtException'"), 'нет перехвата uncaughtException');
  assert.ok(server.includes("process.on('unhandledRejection'"), 'нет перехвата unhandledRejection');
  const block = server.slice(server.indexOf('const onFatal ='), server.indexOf("for (const signal of ['SIGINT'"));
  assert.ok(block.includes('await flushAllStores()'), 'состояние не сохраняется');
  assert.ok(block.includes('await flushTraffic()'), 'статистика трафика не сохраняется');
  assert.ok(block.includes('process.exit(1)'), 'процесс не завершается с ошибкой');
  // Запись не должна блокировать выход навсегда.
  assert.ok(block.includes('setTimeout(() => process.exit(1), 5000)'), 'нет страховки по времени');
});

test('сторож поднимает службу, если она осталась в failed', () => {
  const unit = read('deploy/rss-reader-watchdog.service');
  assert.ok(unit.includes('reset-failed rss-reader'), 'сторож не сбрасывает failed');
  assert.ok(unit.includes('systemctl start rss-reader'), 'сторож не поднимает службу');
  assert.ok(unit.includes('is-active --quiet rss-reader'), 'сторож не проверяет состояние');
  const timer = read('deploy/rss-reader-watchdog.timer');
  assert.ok(timer.includes('OnUnitActiveSec=5min'), 'нет периода проверки');
  const installer = read('deploy/install-vps.sh');
  assert.ok(installer.includes('rss-reader-watchdog.timer'), 'установщик не включает сторож');
  assert.ok(existsSync(path.join(ROOT, 'deploy/rss-reader-watchdog.timer')));
});
