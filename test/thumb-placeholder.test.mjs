// Карточка без картинки: видимая заглушка-буква вместо пустого места.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { letterSvg } from '../public/format.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const css = readFileSync(path.join(ROOT, 'public/style.css'), 'utf8');

test('заглушка-буква действительно используется в разметке превью', () => {
  assert.ok(app.includes('const placeholder = thumbsOn'), 'нет клиентской заглушки');
  // Заглушка строится и без feedId: по названию ленты или id статьи.
  assert.ok(app.includes("item.feedId || item.feedTitle || item.id || '?'"), 'заглушка зависит от одного поля');
  assert.ok(app.includes('letterSvg(thumbSeed, thumbTitle)'), 'буква не рисуется на клиенте');
  // Превью есть у любой карточки в виде «кратко + картинка», даже без обложки.
  assert.ok(app.includes("const showThumb = thumbsOn && mode === 'compact-thumb'"), 'превью может пропасть без картинки');
  assert.ok(app.includes('src="${esc(thumbSource || placeholder)}"'), 'в src не подставляется заглушка');
});

test('буква рисуется для витрины «Читают сейчас»', () => {
  const svg = letterSvg('habr-now', 'Хабр · Читают сейчас');
  assert.match(svg, />Х</, 'нет буквы названия ленты');
  assert.match(svg, /fill="hsl\(\d+ 32% 32%\)"/, 'нет цветного фона');
});

test('у заглушки есть различимый фон в обеих темах', () => {
  const rule = /\.a-thumb \{[^}]*background: var\(--panel-2\)[^}]*\}/.exec(css);
  assert.ok(rule, 'у превью нет фона');
  // Заглушка не должна зависеть от прозрачного значка сайта: у буквы свой фон в SVG.
  assert.ok(app.includes('letterSvg'), 'буква рисуется не модулем format.js');
});

test('после загрузки настоящей обложки превью заменяется', () => {
  assert.ok(app.includes('item.image = res.image; patchCard(id, { background: true })'),
    'обложка не подставляется в карточку');
  // Запасной картинкой тоже служит буква: значок с сервера без сети не придёт.
  assert.ok(app.includes('data-fallback="${esc(placeholder)}"'), 'запасная картинка не клиентская');
  // Значок с сервера остаётся только в дереве подписок, не в карточках.
  const cardBlock = app.slice(app.indexOf('const showThumb'), app.indexOf('const hasThumb'));
  assert.ok(!cardBlock.includes('/api/favicon'), 'карточка снова просит значок с сервера');
});

test('заглушка заполняет кадр любой пропорции', () => {
  assert.match(letterSvg('feed-1', 'Хабр'), /preserveAspectRatio="xMidYMid slice"/, 'квадрат не растянется на кадр');
  assert.ok(css.includes('.article.has-thumb .a-thumb.ph { object-fit: cover;'), 'буква остаётся квадратом по центру');
  assert.ok(/.article.has-thumb .a-thumb\[data-fallback\] \{\s*background-size: cover;/.test(css),
    'фон заглушки у настоящей картинки не растягивается');
});
