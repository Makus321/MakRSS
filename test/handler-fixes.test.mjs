// P2.14: пять обработчиков — «до даты», витрина, удаление ленты, избранное, комментарии.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const core = readFileSync(path.join(ROOT, 'reader-core.mjs'), 'utf8');

const readHandler = core.slice(core.indexOf("route === 'POST /api/read'"), core.indexOf("route === 'POST /api/view'"));
const removeHandler = core.slice(core.indexOf("route === 'POST /api/feeds/remove'"), core.indexOf("route === 'POST /api/feeds/rename'"));

test('P2.14: нечитаемая дата «до» не обнуляет отметки', () => {
  assert.match(readHandler, /if \(Number\.isFinite\(limit\)\)/, 'нет проверки даты');
  // Проверка должна стоять до обнуления списка id.
  const guard = readHandler.indexOf('Number.isFinite(limit)');
  const wipe = readHandler.indexOf('ids = [];', guard > 0 ? guard : 0);
  assert.ok(guard > 0 && wipe > guard, 'список обнуляется до проверки даты');
});

test('P2.14: отметки работают для витрины «Читают сейчас»', () => {
  assert.match(readHandler, /body\.all \|\| body\.feedId === HABR_NOW_ID/, 'нет ветки для витрины');
  assert.match(readHandler, /db\.items\[HABR_NOW_ID\]\.map/, 'id витрины не добавляются');
});

test('P2.14: удаление ленты запоминает прочитанное', () => {
  assert.match(removeHandler, /if \(db\.read\[item\.id\]\) rememberSeen\(item\.id\);/, 'прочитанное не запоминается');
  assert.ok(removeHandler.indexOf('rememberSeen') < removeHandler.indexOf('delete db.read[item.id]'),
    'запоминание идёт после удаления отметки');
});

test('P2.14: избранное считается по существующим статьям', () => {
  // Ищем именно ответ /api/data: он считает unread и starred вместе.
  const at = core.indexOf('unread: unreadExisting');
  assert.ok(at > 0, 'не найден блок счётчиков');
  const block = core.slice(at - 120, at + 300);
  assert.ok(block.includes('db.starred[it.id]'), 'счётчик избранного не проверяет наличие статьи');
  assert.ok(!/starred: Object\.keys\(db\.starred \?\? \{\}\)\.length/.test(block), 'остался прежний счётчик');
});

test('P2.14: догрузка комментариев не удваивает счётчик', () => {
  const block = core.slice(core.indexOf('const more = await provider.load'), core.indexOf('const more = await provider.load') + 900);
  assert.ok(block.includes('added.length'), 'счётчик не использует число добавленных');
  assert.ok(!block.includes('+ more.count'), 'осталось сложение со счётчиком страницы');
});