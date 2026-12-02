// P2.7: ядро создаётся фабрикой, а не import() с параметром в адресе —
// иначе модуль навсегда остаётся в кэше ESM и данные пользователя не освободить.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const core = read('reader-core.mjs');
const server = read('server.mjs');

test('P2.7: ядро экспортирует фабрику', () => {
  assert.ok(core.includes('export function createCore('), 'нет фабрики createCore');
  const factory = core.slice(core.indexOf('export function createCore('));
  for (const name of ['init', 'shutdown', 'stop', 'updateAuth', 'revision', 'isRefreshing', 'handleRequest']) {
    assert.ok(factory.includes(`    ${name},`), 'фабрика не возвращает ' + name);
  }
});

test('P2.7: ядро больше не тянется через import() с параметром', () => {
  assert.ok(server.includes("import { createCore } from './reader-core.mjs'"), 'нет статического импорта');
  assert.ok(server.includes('const mod = createCore();'), 'ядро создаётся не фабрикой');
  assert.ok(!/import\(`\.\/reader-core\.mjs\?u=/.test(server), 'остался импорт с ?u=');
});

test('P2.7: в ядре нет модульных экспортов (состояние внутри фабрики)', () => {
  const exports = [...core.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|class)\s+(\w+)/gm)].map((m) => m[1]);
  assert.deepEqual(exports, ['createCore'], 'наружу торчат внутренние объявления: ' + exports.join(', '));
});

test('P2.7: остановка ядра освобождает данные', () => {
  const start = core.indexOf('function stop() {');
  assert.ok(start > 0, 'нет stop()');
  const body = core.slice(start, start + 1200);
  assert.ok(body.includes('store?.close'), 'хранилище не закрывается');
  assert.ok(body.includes('stopped = true'), 'ядро не помечается остановленным');
});