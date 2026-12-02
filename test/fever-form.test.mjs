// P2.5: Fever принимает форму и JSON, флаг unread_recently_read — по наличию.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const fever = readFileSync(path.join(ROOT, 'lib/fever.mjs'), 'utf8');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

const handle = fever.slice(fever.indexOf('export async function handleFever'),
  fever.indexOf('const apiKey = form.get', fever.indexOf('export async function handleFever')));

test('P2.5: JSON-тело разбирается, форма тоже', () => {
  assert.ok(handle.includes("body.startsWith('{')"), 'JSON-тело не проверяется');
  assert.ok(handle.includes('JSON.parse(body)'), 'JSON-тело не разбирается');
  assert.ok(handle.includes('new URLSearchParams(body)'), 'форма перестала разбираться');
  // Порядок: сначала JSON, форма — если JSON не дал полей.
  assert.ok(handle.indexOf('JSON.parse(body)') < handle.indexOf('new URLSearchParams(body)'),
    'форма разбирается раньше JSON');
});

test('P2.5: unread_recently_read срабатывает по наличию параметра', () => {
  const block = fever.slice(fever.indexOf('const unreadRecently'), fever.indexOf('const unreadRecently') + 300);
  assert.ok(block.includes("form.has('unread_recently_read')"), 'флаг проверяется по значению');
  assert.ok(block.includes("!== '0'"), 'явный ноль не отключает флаг');
});

test('P2.5: запись по-прежнему запускается и по api=mark', () => {
  const block = fever.slice(fever.indexOf('const isWrite'), fever.indexOf('const isWrite') + 300);
  for (const key of ["api === 'mark'", "api === 'save'", "form.has('mark')", "form.has('save')", "form.has('unread_recently_read')"]) {
    assert.ok(block.includes(key), 'потеряно условие ' + key);
  }
});