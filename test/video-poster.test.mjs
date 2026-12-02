// Постер видео не должен оставаться в статье пустой рамкой.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractArticle } from '../lib/readability.mjs';

const page = (body) => `<!doctype html><html><head><title>Новость</title></head><body><article>${body}</article></body></html>`;

test('постер YouTube вырезается', () => {
  const html = page(`
    <p>Текст новости, достаточно длинный, чтобы разбор сработал как обычно.</p>
    <p>Видео к этой новости: смотреть видео youtube:hajY_4s8dKc</p>
    <figure><img src="https://i.ytimg.com/vi/hajY_4s8dKc/uhddefault.jpg" alt=""></figure>
    <figure><img src="https://media.ixbt.games/fit-in/1280x/https://i.ytimg.com/vi/hajY_4s8dKc/uhddefault.jpg" alt=""></figure>
    <figure><img src="https://media.ixbt.games/816x459/smart/ixbt-data/742681/shot.jpg" width="816" height="459" alt=""></figure>`);
  const article = extractArticle(html, 'https://ixbt.games/news/1.html');
  const images = [...article.html.matchAll(/<img[^>]*src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(!images.some((src) => /ytimg|youtube\.com/i.test(src)), 'постер видео остался: ' + images.join(', '));
  assert.ok(images.some((src) => /shot\.jpg/.test(src)), 'обычная картинка потеряна');
});

test('пустых рамок после постера не остаётся', () => {
  const html = page(`
    <p>Текст новости про игру и её обновление, чтобы разбор не считал это меню.</p>
    <figure><img src="https://i.ytimg.com/vi/abcdefgh/uhddefault.jpg" alt=""></figure>
    <p>Ещё один абзац текста, чтобы статья выглядела нормально.</p>`);
  const article = extractArticle(html, 'https://example.com/a');
  assert.ok(!/<figure>\s*<\/figure>/.test(article.html), 'осталась пустая фигура');
});