// P2.1: «непрочитанных» в статистике считается по карте отметок state.read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { countUnread } from '../lib/state-stats.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('P2.1: считаются только статьи без отметки', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const read = { a: 1, c: 2 };
  assert.equal(countUnread(items, read), 1);
});

test('P2.1: пустая карта — все статьи непрочитаны', () => {
  assert.equal(countUnread([{ id: 'a' }, { id: 'b' }], undefined), 2);
  assert.equal(countUnread([{ id: 'a' }, { id: 'b' }], {}), 2);
});

test('P2.1: мусор вместо данных не ломает подсчёт', () => {
  assert.equal(countUnread(null, { a: 1 }), 0);
  assert.equal(countUnread([{ id: 'a' }, null, undefined], { a: 1 }), 2);
});

test('P2.1: сервер использует общий подсчёт', () => {
  const server = readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  assert.ok(server.includes("import { countUnread } from './lib/state-stats.mjs'"), 'нет импорта');
  assert.ok(server.includes('unread: countUnread(items, state.read)'), 'счётчик не исправлен');
  assert.ok(!server.includes('items.filter((item) => !item.read)'), 'остался старый подсчёт');
});