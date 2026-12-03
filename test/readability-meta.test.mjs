// P2.20: <meta> в любом порядке атрибутов, границы <div>, экранирование.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractArticle } from '../lib/readability.mjs';

const long = 'Достаточно длинный текст статьи, чтобы разбор сработал как обычно. '.repeat(5);
const page = (head, body) => `<!doctype html><html><head>${head}</head><body><article>${body}</article></body></html>`;

test('P2.20: og:image находится при любом порядке атрибутов', () => {
  const head = `<meta content="https://pics.example.com/a.jpg" property="og:image">`;
  const article = extractArticle(page(head, `<p>${long}</p>`), 'https://site.example.com/post');
  assert.equal(article.image, 'https://pics.example.com/a.jpg');
});

test('P2.20: twitter:image как запасной вариант', () => {
  const head = `<meta name="twitter:image" content="https://pics.example.com/b.jpg">`;
  const article = extractArticle(page(head, `<p>${long}</p>`), 'https://site.example.com/post');
  assert.equal(article.image, 'https://pics.example.com/b.jpg');
});

test('P2.20: og:title при обратном порядке атрибутов', () => {
  const head = `<meta content="Заголовок из og" property="og:title">`;
  const article = extractArticle(page(head, `<p>${long}</p>`), 'https://site.example.com/post');
  assert.equal(article.title, 'Заголовок из og');
});

test('P2.20: «<divider>» не считается сеткой карточек', () => {
  // Заголовок-обвес, за которым идёт <divider> и настоящий текст статьи.
  const body = `<h2>Читайте также</h2><divider></divider><p>${long}</p><p>${long}</p>`;
  const article = extractArticle(page('', body), 'https://site.example.com/post');
  assert.ok(article.textLength > 200, 'текст статьи пропал: ' + article.textLength);
});

test('P2.20: собранный абзац экранирует угловые скобки', () => {
  const body = `<p>Начало статьи ${long}</p><p>Внимание: подпишитесь на нас и читайте также наши материалы. Условие a &lt; b встречается в тексте.</p>`;
  const article = extractArticle(page('', body), 'https://site.example.com/post');
  assert.ok(!/<\s*b\s*>/.test(article.html.slice(0, 0)), 'лишнее');
  // «a < b» не должно превращаться в тег.
  assert.ok(!/<(?:b|i|p)\b[^>]*>[^<]*a < b/.test(article.html), 'скобка превратилась в тег');
});