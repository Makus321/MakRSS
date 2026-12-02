// P2.8: ключ Fever не открывает админку, 5xx не отдаёт текст исключения.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');

test('P2.8: api_key принимается только на /fever/', () => {
  const start = server.indexOf("const key = url?.searchParams?.get('api_key');");
  assert.ok(start > 0, 'не найдена ветка api_key');
  const block = server.slice(start, start + 400);
  assert.ok(block.includes('/^\\/fever(\\/|$)/'), 'ключ не ограничен путём /fever/');
});

test('P2.8: админка требует роль администратора', () => {
  const start = server.indexOf('async function adminApi');
  const block = server.slice(start, start + 400);
  assert.ok(block.includes("me.role !== 'admin'"), 'нет проверки роли');
});

test('P2.8: 5xx отдаёт общую фразу, а не текст исключения', () => {
  assert.ok(server.includes("status >= 500 ? 'внутренняя ошибка сервера (подробности в журнале)'"),
    'текст исключения может уйти клиенту');
  // Текст исключения допустим только в ветке 4xx.
  const masking = server.indexOf('const message = status >= 500');
  assert.ok(masking > 0, 'нет разделения 5xx и 4xx');
  assert.ok(server.slice(masking, masking + 200).includes('внутренняя ошибка сервера'), '5xx без общей фразы');
});

test('P2.8: 4xx по-прежнему объясняют причину', () => {
  const start = server.indexOf('const message = status >= 500');
  assert.ok(start > 0, 'не найдено вычисление сообщения');
  const block = server.slice(start, start + 300);
  assert.ok(block.includes('String(err.message ?? err)'), 'клиентские ошибки потеряли текст');
});