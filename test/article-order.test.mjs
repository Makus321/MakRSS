// Порядок в начале статьи: заголовок, затем картинка.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { headingBeforeHero } from '../lib/article-order.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const core = readFileSync(path.join(ROOT, 'reader-core.mjs'), 'utf8');

test('картинка меняется местами с заголовком', () => {
  const html = '<figure><img src="https://pics.example.com/a.jpg" alt=""></figure>\n<h1><span>Заголовок</span></h1>\n<p>Текст</p>';
  const fixed = headingBeforeHero(html);
  assert.match(fixed, /^<h1><span>Заголовок<\/span><\/h1>\s*<figure>/);
});

test('текст без картинки в начале не меняется', () => {
  const html = '<p>Просто текст статьи без картинки.</p>';
  assert.equal(headingBeforeHero(html), html);
});

test('картинка без заголовка остаётся на месте', () => {
  const html = '<figure><img src="https://pics.example.com/a.jpg" alt=""></figure><p>Текст</p>';
  assert.equal(headingBeforeHero(html), html);
});

test('правильный порядок не трогается', () => {
  const html = '<h1>Заголовок</h1>\n<figure><img src="https://pics.example.com/a.jpg" alt=""></figure><p>Текст</p>';
  assert.equal(headingBeforeHero(html), html);
});

test('помощник применяется и при отдаче тела', () => {
  const occurrences = core.split('headingBeforeHero(').length - 1;
  assert.ok(occurrences >= 3, 'ожидалось применение в чистке и двух местах отдачи, найдено: ' + occurrences);
});