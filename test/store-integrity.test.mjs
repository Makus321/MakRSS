// Волна 2: целостность данных (P1.11, P1.12, P1.13).
// Проверки статические: pruneState/toMeta/runCwebp живут внутри фабрики ядра.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const core = readFileSync(path.join(ROOT, 'reader-core.mjs'), 'utf8');

test('P1.11: pruneState не трогает избранное', () => {
  const start = core.indexOf('function pruneState()');
  assert.ok(start > 0, 'не найдена функция pruneState');
  const body = core.slice(start, core.indexOf('// ---------------------------------------------------------- обновление лент', start));
  assert.ok(!body.includes('db.starred'), 'избранное снова под чисткой');
  assert.ok(body.includes('const map = db.read;'), 'чистка должна идти только по db.read');
});

test('P1.12: meta статьи хранит поля Telegram и принимает внутренние картинки', () => {
  assert.ok(core.includes('messageId: item.messageId ?? null'), 'в meta нет messageId');
  assert.ok(core.includes('imageFileId: item.imageFileId ?? null'), 'в meta нет imageFileId');
  const start = core.indexOf('function usableImage(url)');
  const body = core.slice(start, core.indexOf('async function reachableImage', start));
  assert.ok(body.includes('/^\\/api\\/media\\?/i.test(value)'), 'внутренние картинки отбрасываются');
});

test('P1.13: очередь cwebp ограничена', () => {
  assert.ok(core.includes('const CWEBP_QUEUE_LIMIT'), 'нет предела очереди');
  const start = core.indexOf('async function runCwebp');
  const body = core.slice(start, core.indexOf('async function compressToWebp', start));
  assert.ok(body.includes('cwebpQueue.length >= CWEBP_QUEUE_LIMIT'), 'предел очереди не проверяется');
  assert.ok(body.includes("return 'failed'"), 'при переполнении нет возврата к оригиналу');
});