// P2.13: относительные ссылки считаются от адреса после редиректов.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractArticle } from '../lib/readability.mjs';
import { parseFeed } from '../lib/feed.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const core = readFileSync(path.join(ROOT, 'reader-core.mjs'), 'utf8');

const page = (body) => `<!doctype html><html><head><title>Статья</title></head><body><article>${body}</article></body></html>`;

test('картинки статьи резолвятся от переданной базы', () => {
  const long = 'Достаточно длинный текст статьи, чтобы разбор не считал это меню навигации. '.repeat(3);
  const html = page(`<p>${long}</p>
    <figure><img src="/pics/a.jpg" alt=""></figure>
    <p>${long}</p>
    <figure><img src="b.jpg" alt=""></figure>`);
  const fromRedirect = extractArticle(html, 'https://new.example.com/2026/12/post.html');
  const imgs = [...fromRedirect.html.matchAll(/<img[^>]*src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(imgs.includes('https://new.example.com/pics/a.jpg'), 'абсолютный путь не привязан к новой базе: ' + imgs.join(', '));
  assert.ok(imgs.includes('https://new.example.com/2026/12/b.jpg'), 'относительный путь не привязан к новой базе');
});

test('ссылки в ленте резолвятся от переданной базы', () => {
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>Лента</title>
    <item><title>Пост</title><link>/post/1</link><description>текст</description></item>
  </channel></rss>`;
  const parsed = parseFeed(xml, 'https://redirected.example.com/feed', 'f1');
  assert.equal(parsed.items[0].link, 'https://redirected.example.com/post/1');
});

test('в ядре базой служит адрес после редиректа', () => {
  assert.ok(core.includes('parseFeed(res.text, res.finalUrl || feed.url, feed.id)'), 'лента разбирается от исходного адреса');
  assert.ok(core.includes('extractArticle(res.text, res.finalUrl || target.link)'), 'статья разбирается от исходного адреса');
  assert.ok(core.includes('discoverFeedLinks(first.text, first.finalUrl || url)'), 'объявления ленты ищутся от исходного адреса');
});