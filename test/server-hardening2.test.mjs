// P3.5: сервер — ошибки прослушивания, nosniff, 404 без ядра, миграция, тело запроса.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
const core = readFileSync(path.join(ROOT, 'reader-core.mjs'), 'utf8');
const store = readFileSync(path.join(ROOT, 'lib/store.mjs'), 'utf8');

test('P3.5: ошибка прослушивания порта не роняет процесс молча', () => {
  assert.ok(server.includes("server.on('error', listenFailed("), 'нет обработчика у http-сервера');
  assert.ok(server.includes("httpsServer?.on('error', listenFailed("), 'нет обработчика у https-сервера');
  assert.ok(server.includes('process.exit(1)'), 'служба не выходит с ошибкой');
});

test('P3.5: статика отдаётся с nosniff', () => {
  const staticFn = server.slice(server.indexOf('async function serveStaticFromPublic'), server.indexOf('const users = await new Users'));
  assert.ok(staticFn.includes("'x-content-type-options': 'nosniff'"), 'статика без nosniff');
  const adminFn = server.slice(server.indexOf('async function serveAdminFile'), server.indexOf('const server = createServer'));
  assert.ok(adminFn.includes("'x-content-type-options': 'nosniff'"), 'админка без nosniff');
});

test('P3.5: неизвестный адрес отвечает 404 без поднятия ядра', () => {
  const block = server.slice(server.indexOf('// --- всё остальное'), server.indexOf("// Ошибки клиента"));
  assert.ok(block.includes("res.writeHead(404"), 'нет 404');
  assert.ok(!block.includes('coreFor(fallback)'), 'ядро всё ещё поднимается ради 404');
});

test('P3.5: миграция переносит состояние последним', () => {
  const fn = server.slice(server.indexOf('async function migrateLegacyData'), server.indexOf('// ------------------------------------------------------------------ утилиты'));
  const order = fn.indexOf("['content', 'media', 'state.json']");
  assert.ok(order > 0, 'порядок переноса не задан явно');
  assert.ok(fn.includes('if (!existsSync(targetState))'), 'нет проверки, что состояние перенесено');
});

test('P3.5: отложенное сохранение ловит ошибку', () => {
  const fn = store.slice(store.indexOf('saveStateSoon(delay'), store.indexOf('async saveStateNow'));
  assert.ok(fn.includes('.catch('), 'ошибка сохранения остаётся необработанной');
});

test('P3.5: предел тела запроса проверяется', () => {
  // Функция длинная: берём окно до следующего объявления.
  const start = core.indexOf('function readBody(req, limit');
  const next = core.indexOf('function ', start + 10);
  const fn = core.slice(start, next > start ? next : start + 4000);
  assert.ok(fn.includes('Number.isFinite(raw)'), 'предел не проверяется');
  assert.ok(fn.includes('Math.min(raw, 32 * 1024 * 1024)'), 'нет верхней границы');
  assert.ok(fn.includes('if (size > cap)'), 'сравнение идёт с непроверенным пределом');
});
