// Короткие статьи Хабра (23.12): trimPromoTail принимал собственный <h1> статьи
// за заголовок-анонс и вырезал с него всё тело. Санитайзер возвращал пустоту,
// и тело показывалось голым текстом с миниатюрой карточки (320px) вместо статьи.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { habrArticleNumber } from '../public/format.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const trimStart = app.indexOf('function trimPromoTail(');
const trim = app.slice(trimStart, trimStart + 1400);

test('номер статьи Хабра извлекается из любой ссылки на неё', () => {
  assert.equal(habrArticleNumber('https://habr.com/ru/articles/1124278/'), '1124278');
  assert.equal(habrArticleNumber('https://habr.com/ru/articles/1124278/?utm_source=habrahabr&utm_medium=rss'), '1124278');
  assert.equal(habrArticleNumber('https://habr.com/ru/companies/yoomoney/articles/1124284/'), '1124284');
  assert.equal(habrArticleNumber('https://habr.com/ru/companies/alfa/articles/1124140/'), '1124140');
  assert.equal(habrArticleNumber('https://example.com/other/1'), '');
  assert.equal(habrArticleNumber(''), '');
});

test('свой заголовок статьи не считается анонсом и не вырезает тело', () => {
  assert.ok(app.includes('trimPromoTail(root, baseUrl)'), 'в sanitize не передаётся адрес статьи');
  assert.ok(trim.includes('function trimPromoTail(root, baseUrl = \'\')'), 'trimPromoTail не принимает baseUrl');
  assert.ok(trim.includes('const self = habrArticleNumber(baseUrl)'), 'номер своей статьи не вычисляется');
  assert.ok(trim.includes('if (self && habrArticleNumber(href) === self) continue;'),
    'свой заголовок не пропускается');
  assert.ok(!app.includes('trimPromoTail(root);'), 'остался вызов без baseUrl');
});

test('анонс другой статьи по-прежнему вырезается (условия не ослаблены)', () => {
  assert.ok(trim.includes('if (links.length !== 1) continue;'), 'заголовок не только из ссылки');
  assert.ok(trim.includes('if (!text || text !== linkText) continue;'), 'текст заголовка не равен тексту ссылки');
  assert.ok(trim.includes('if (!/\\/articles\\/\\d+/.test(href)) continue;'), 'ссылка не на статью');
  assert.ok(trim.includes('for (let j = nodes.length - 1; j >= i; j -= 1) nodes[j].remove();'), 'хвост не вырезается');
  assert.ok(trim.includes('const from = Math.max(0, nodes.length - 12);'), 'обход хвоста изменился');
});
