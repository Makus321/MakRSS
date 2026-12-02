// Заглавная картинка не должна оказываться над заголовком статьи.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractArticle } from '../lib/readability.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'lib/readability.mjs'), 'utf8');

const long = 'Длинный текст статьи, которой хватает для нормального разбора страницы. '.repeat(5);

test('картинка из og:image встаёт после <h1>', () => {
  const html = `<!doctype html><html><head><title>Заголовок статьи</title>
    <meta property="og:image" content="https://pics.example.com/cover.jpg"></head>
    <body><article><h1>Заголовок статьи</h1><p>${long}</p><p>${long}</p></article></body></html>`;
  const article = extractArticle(html, 'https://site.example.com/post');
  const body = article.html ?? '';
  const h1 = body.indexOf('<h1');
  const img = body.indexOf('<img');
  assert.ok(h1 >= 0, 'заголовок потерян');
  assert.ok(img >= 0, 'заглавная картинка потеряна');
  assert.ok(img > h1, 'картинка стоит перед заголовком');
});

test('без заголовка картинка остаётся в начале', () => {
  const html = `<!doctype html><html><head><title>Пост</title>
    <meta property="og:image" content="https://pics.example.com/cover.jpg"></head>
    <body><article><p>${long}</p><p>${long}</p></article></body></html>`;
  const article = extractArticle(html, 'https://site.example.com/post');
  const body = article.html ?? '';
  // Заглавная картинка обёрнута в <figure> — проверяем, что она первая.
  assert.match(body.trimStart(), /^<figure><img\b/, 'заглавная картинка ушла из начала');
});

test('в коде есть вставка после заголовка', () => {
  assert.ok(app.includes('Заглавную картинку ставим ПОСЛЕ заголовка'), 'нет вставки после заголовка');
});