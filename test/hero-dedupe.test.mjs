// Заглавная картинка не дублируется, если тот же файл уже есть в тексте.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractArticle, imageIdentity } from '../lib/readability.mjs';

const page = (body, og) => `<!doctype html><html><head><title>Статья</title>
${og ? `<meta property="og:image" content="${og}">` : ''}</head><body><article><h1>Статья</h1>${body}</article></body></html>`;

test('imageIdentity: размер в имени и префикс Хабра не мешают', () => {
  const a = imageIdentity('https://mobile-review.com/all/wp-content/uploads/2026/11/56468411-800x629.jpg');
  const b = imageIdentity('https://mobile-review.com/all/wp-content/uploads/2026/11/56468411.jpg');
  assert.equal(a, b, 'миниатюра и полный файл не совпали');
  assert.equal(
    imageIdentity('https://habrastorage.org/r/w1200/getpro/habr/x.png'),
    imageIdentity('https://habrastorage.org/getpro/habr/x.png'),
  );
  assert.equal(imageIdentity(''), '');
});

test('imageIdentity: прокси iXBT с размером указывает на тот же файл', () => {
  const hero = 'https://media.ixbt.com/1600x900/smart/jpeg/https://www.ixbt.com/img/r30/00/02/92/22/cover.jpg';
  const inline = 'https://media.ixbt.com/fit-in/918x600/https://www.ixbt.com/img/r30/00/02/92/22/cover.jpg';
  const direct = 'https://www.ixbt.com/img/r30/00/02/92/22/cover.jpg';
  assert.equal(imageIdentity(hero), imageIdentity(inline), 'размер прокси не учтён');
  assert.equal(imageIdentity(hero), imageIdentity(direct), 'прокси и прямой адрес не совпали');
  assert.equal(imageIdentity(hero), 'ixbt.com/img/r30/00/02/92/22/cover.jpg');
});

test('заглавная картинка не добавляется, если тот же файл уже в тексте', () => {
  const html = page(
    '<p>Текст статьи, достаточно длинный, чтобы разбор сработал как обычно.</p>'
    + '<figure><img src="https://mobile-review.com/all/wp-content/uploads/2026/11/56468411.jpg" alt=""></figure>',
    'https://mobile-review.com/all/wp-content/uploads/2026/11/56468411-800x629.jpg',
  );
  const article = extractArticle(html, 'https://mobile-review.com/a/');
  const images = [...article.html.matchAll(/<img[^>]*src="([^"]+)"/g)].map((m) => m[1]);
  const same = images.filter((src) => imageIdentity(src) === imageIdentity('https://mobile-review.com/all/wp-content/uploads/2026/11/56468411.jpg'));
  assert.equal(same.length, 1, 'картинка показана ' + same.length + ' раз(а)');
});

test('заглавная картинка добавляется, если в тексте её нет', () => {
  const html = page(
    '<p>Текст статьи без иллюстраций, но достаточно длинный для разбора.</p>'
    + '<figure><img src="https://mobile-review.com/all/wp-content/uploads/2026/11/other.jpg" alt=""></figure>',
    'https://mobile-review.com/all/wp-content/uploads/2026/11/anons-800x629.jpg',
  );
  const article = extractArticle(html, 'https://mobile-review.com/a/');
  const images = [...article.html.matchAll(/<img[^>]*src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(images.some((src) => /anons/.test(src)), 'заглавная картинка потеряна');
});