// P2.22: разбор srcset не режет адреса по запятым.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitSrcset } from '../public/srcset.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

test('P2.22: обычный srcset делится по кандидатам', () => {
  assert.deepEqual(splitSrcset('a.jpg 1x, b.jpg 2x'), ['a.jpg 1x', 'b.jpg 2x']);
  assert.deepEqual(splitSrcset('a.jpg 480w,b.jpg 960w'), ['a.jpg 480w', 'b.jpg 960w']);
  assert.deepEqual(splitSrcset('  /a.jpg 1x ,  /b.jpg 2x  '), ['/a.jpg 1x', '/b.jpg 2x']);
});

test('P2.22: data-URL с запятой не разрывается', () => {
  assert.deepEqual(splitSrcset('data:image/png;base64,AAAA 1x, /b.jpg 2x'), ['data:image/png;base64,AAAA 1x', '/b.jpg 2x']);
});

test('P2.22: запятая внутри адреса без дескриптора остаётся в адресе', () => {
  const parts = splitSrcset('/img/a,b.jpg 2x');
  assert.deepEqual(parts, ['/img/a,b.jpg 2x']);
});

test('P2.22: пустое значение даёт пустой список', () => {
  assert.deepEqual(splitSrcset(''), []);
  assert.deepEqual(splitSrcset('   '), []);
  assert.deepEqual(splitSrcset(null), []);
});

test('P2.22: клиент использует общий разборщик и раскрывает сущности', () => {
  assert.ok(app.includes("from './srcset.js'"), 'нет импорта разборщика');
  assert.ok(app.includes('splitSrcset(value)'), 'srcset режется по запятым');
  assert.match(app, /replace\(\/&amp;\/g, '&'\)/, 'сущности в адресах не раскрываются');
  assert.ok(!/\$\{esc\(src\)\}/.test(app.split('img-alone')[0] ?? ''), 'двойное экранирование');
});