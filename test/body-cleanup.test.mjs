// Тело статьи: комментарии и служебные картинки не должны попадать в текст.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractArticle } from '../lib/readability.mjs';

const page = (body) => `<!doctype html><html><head><title>Новость</title></head><body>
<article><h1>Новость</h1>${body}</article></body></html>`;

test('блок комментариев не попадает в тело статьи', () => {
  const html = page(`
    <p>Абзац самой статьи, его должно быть видно целиком и без обрезков.</p>
    <div class="comments-header"><h2>Комментарии (67)</h2></div>
    <div class="comments-static-list">
      <div class="comment-tone"><p>Я, как житель мегаполиса, примеряю на себя условия и вижу, что льготы отменят.</p></div>
    </div>`);
  const article = extractArticle(html, 'https://www.ixbt.com/news/1.html');
  assert.ok(article.html.includes('Абзац самой статьи'), 'текст статьи потерян');
  assert.ok(!/житель мегаполиса/.test(article.html), 'комментарий попал в тело');
});

test('значки достижений и аватары вырезаются', () => {
  const html = page(`
    <p>Текст статьи без картинок, но с полезной информацией для читателя.</p>
    <p><img src="https://www.ixbt.com/images/achievement/old_3.svg" width="16" height="16" alt="достижение">
       <img src="https://www.ixbt.com/images/achievement/somebodys_right_5.svg" width="16" height="16" alt="достижение">
       <img src="https://media.ixbt.com/1600x900/photo.jpg" width="800" height="600" alt="фотография"></p>`);
  const article = extractArticle(html, 'https://www.ixbt.com/news/1.html');
  const images = [...article.html.matchAll(/<img[^>]*src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(!images.some((src) => /achievement/.test(src)), 'значок остался в статье');
  assert.ok(images.some((src) => /photo\.jpg/.test(src)), 'настоящая иллюстрация потеряна');
});

test('санитайзер сохраняет размеры картинки для фильтра значков', async () => {
  const { sanitizeHtml } = await import('../lib/html-sanitize.mjs');
  const out = sanitizeHtml('<p><img src="https://example.com/a.png" width="16" height="16" alt="x"></p>', 'https://example.com/');
  assert.ok(out.includes('width="16"'), 'ширина потеряна');
  assert.ok(out.includes('height="16"'), 'высота потеряна');
  const bad = sanitizeHtml('<p><img src="https://example.com/a.png" width="100%" style="x"></p>', 'https://example.com/');
  assert.ok(!bad.includes('width="100%"'), 'нечисловая ширина прошла');
  assert.ok(!bad.includes('style='), 'style прошёл');
});