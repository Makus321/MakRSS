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
  assert.ok(app.includes('const placeholder = letterSource || iconSource;'), 'буква не попадает в src');
  assert.ok(app.includes('Boolean(thumbSource || placeholder)'), 'превью не показывается без картинки');
  assert.ok(app.includes('src="${esc(thumbSource || placeholder)}"'), 'в src по-прежнему только значок ленты');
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
  assert.ok(app.includes('data-fallback="${esc(iconSource)}"'), 'нет запасного значка для настоящей картинки');
});
