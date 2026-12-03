// P3.6: OPML без мутации, секрет сессии, границы GIF, валидация дерева, мёртвый код.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const core = readFileSync(path.join(ROOT, 'reader-core.mjs'), 'utf8');

const win = (from, length = 1600) => {
  const start = core.indexOf(from);
  assert.ok(start > 0, 'не найден фрагмент: ' + from);
  return core.slice(start, start + length);
};

test('P3.6: экспорт OPML не меняет порядок папок в базе', () => {
  const fn = win('function toOpml()', 900);
  assert.ok(fn.includes('[...db.folders].sort('), 'sort() вызывается на самом массиве');
  assert.ok(!/db\.folders\.sort\(/.test(fn), 'осталась сортировка на месте');
});

test('P3.6: секрет сессии защищён от пустого значения', () => {
  const fn = win('function sessionSecret()', 900);
  assert.ok(fn.includes('state.auth.secret'), 'нет доступа через проверенный объект');
  assert.ok(fn.includes('secret.length < 32'), 'короткий секрет не пересоздаётся');
  assert.ok(fn.includes('newSecret()'), 'нет генерации');
});

test('P3.6: firstGifFrame проверяет границы файла', () => {
  const fn = win('function firstGifFrame', 1800);
  assert.ok(fn.includes('imageStart + 10 > buffer.length'), 'нет проверки заголовка кадра');
  assert.ok(fn.includes('if (offset > buffer.length) return null;'), 'нет проверки после LZW-кода');
});

test('P3.6: POST /api/tree отбрасывает некорректные записи', () => {
  const fn = win("route === 'POST /api/tree'", 900);
  assert.ok(fn.includes('asList(body.folders'), 'массивы не ограничиваются');
  assert.ok(fn.includes("typeof row === 'object'"), 'записи не проверяются');
  assert.ok(fn.includes('!Array.isArray(row)'), 'массив в записях не отбрасывается');
});

test('P3.6: мёртвый код в ядре убран', () => {
  assert.ok(!core.includes('const isLocalRequest = (req) =>'), 'осталась неиспользуемая функция');
  assert.ok(!core.includes('const SHORT_SESSION_TTL'), 'осталась неиспользуемая константа');
  assert.ok(!core.includes('const filled = values.filter'), 'осталась отладочная переменная');
});
