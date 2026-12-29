// 29.12: после 404 /api/thumb буква-заглушка «пропадала через 1–3 с»: первая
// ошибка подставляла букву и снимала data-fallback, а следующая ошибка этой же
// картинки попадала в startEvents-обработчик, который делал img.remove().
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const core = readFileSync(path.join(ROOT, 'reader-core.mjs'), 'utf8');

test('ошибка превью с data-thumb не удаляет картинку-заглушку', () => {
  const m = /if \(img\.dataset\.thumb\) \{([\s\S]*?)\n    \}/.exec(app);
  assert.ok(m, 'не найден обработчик data-thumb в startEvents');
  const body = m[1].split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.ok(!body.includes('img.remove()'), 'снова удаляет img превью при ошибке');
  assert.ok(body.includes('return;'), 'обработчик должен просто выйти');
  // Значки лент по-прежнему убираем при ошибке.
  assert.ok(app.includes("if (img.closest('#tree')) {"), 'потеряна обработка значков лент');
});

test('data-fallback не снимается после подстановки буквы', () => {
  assert.ok(!app.includes('delete img.dataset.fallback;'), 'снова снимает data-fallback');
  const i = app.indexOf('const fallback = img.dataset.fallback;');
  assert.ok(i > 0);
  const block = app.slice(i, i + 500);
  assert.ok(block.includes('img.src = fallback;'), 'буква не подставляется');
});

test('лимит размера миниатюры поднят (PNG 6.7 МБ → раньше 404)', () => {
  assert.match(core, /const THUMB_MAX_BYTES = 16 \* 1024 \* 1024;/, 'THUMB_MAX_BYTES не поднят');
});
