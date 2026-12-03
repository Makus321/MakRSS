// Чистка статьи: srcset без мусорных кандидатов и анонсы вроде «Читайте ещё
// материалы по теме» (iXBT) больше не попадают в текст.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSrcset, sanitizeHtml } from '../lib/html-sanitize.mjs';
import { cleanupArticleBody } from '../lib/readability.mjs';

const BASE = 'https://habr.com/ru/companies/piter/articles/1115502/';

test('srcset: сущность перевода строки не становится адресом картинки', () => {
  const raw = 'https://cdn.example/a-780.png 780w,&#10;       https://cdn.example/a-1560.png 781w';
  const out = normalizeSrcset(raw, BASE);
  assert.ok(!out.includes('&#'), 'в списке остался остаток сущности');
  assert.ok(!out.includes('habr.com/ru/companies'), 'адрес страницы попал в картинки');
  assert.equal(out, 'https://cdn.example/a-780.png 780w, https://cdn.example/a-1560.png 781w');
});

test('srcset: санитайзер приводит атрибут к тому же виду', () => {
  const html = '<p><img src="https://cdn.example/a.png" srcset="https://cdn.example/a-780.png 780w,&#10; https://cdn.example/a-1560.png 1560w"></p>';
  const out = sanitizeHtml(html, BASE);
  assert.ok(out.includes('srcset="https://cdn.example/a-780.png 780w, https://cdn.example/a-1560.png 1560w"'), out);
  assert.ok(!out.includes('&#'), 'сущность осталась в srcset');
});

test('srcset: адрес страницы без дескриптора отбрасывается', () => {
  const out = normalizeSrcset(`https://cdn.example/a.png 780w, ${BASE}`, BASE);
  assert.equal(out, 'https://cdn.example/a.png 780w');
});

test('srcset: посторонние схемы не проходят', () => {
  const out = normalizeSrcset('javascript:alert(1) 1x, data:text/html;base64,AAA 2x', BASE);
  assert.equal(out, '');
});

test('srcset: дубликаты убираются, дескрипторы сохраняются', () => {
  const out = normalizeSrcset('https://cdn.example/a.png 1x, https://cdn.example/a.png 2x', BASE);
  assert.equal(out, 'https://cdn.example/a.png 1x');
});

test('анонсы iXBT вычищаются из тела статьи', () => {
  const html = `<h1>Заголовок</h1>
    <p>Основной текст статьи, который должен остаться целиком и без изменений.</p>
    <div class="read-more-box">
      <h3>Читайте ещё материалы по теме:</h3>
      <p><span>Не пропускайте наши новости</span> <span>Добавьте сайт в предпочитаемые источники, чтобы видеть нас чаще</span>
      <a href="https://www.google.com/preferences/source?q=ixbt.games">Добавить в Google</a></p>
      <figure><img src="https://media.ixbt.games/1.jpg" alt=""></figure>
    </div>`;
  const out = cleanupArticleBody(html, 'https://ixbt.games/news/1.html');
  assert.match(out, /Основной текст статьи/, 'потерялся текст статьи');
  assert.ok(!out.includes('Читайте ещё материалы'), 'заголовок анонса остался');
  assert.ok(!out.includes('Не пропускайте наши новости'), 'подпись осталась');
  assert.ok(!out.includes('Добавить в Google'), 'ссылка на Google осталась');
});

test('анонс без класса-обёртки убирается по фразе', () => {
  const html = `<p>Текст.</p><h3>Читайте ещё материалы по теме:</h3>
    <p><span>Не пропускайте наши новости</span></p>`;
  const out = cleanupArticleBody(html, 'https://example.com/a');
  assert.ok(!/Читайте ещё материалы/.test(out), 'заголовок остался');
  assert.ok(!/Не пропускайте наши новости/.test(out), 'строка осталась');
  assert.match(out, /Текст\./);
});

test('обычная статья не страдает от чистки', () => {
  const html = '<h1>Заголовок</h1><p>Первый абзац статьи про Databricks и Delta Lake.</p><figure><img src="https://cdn.example/a.png" alt=""></figure>';
  const out = cleanupArticleBody(html, BASE);
  assert.match(out, /Первый абзац статьи/);
  assert.match(out, /<img src="https:\/\/cdn\.example\/a\.png"/);
});


test('вставленная обложка не дублирует первую картинку статьи', () => {
  const cover = 'https://cdn.example/cover.png';
  const html = `<figure><img src="${cover}" alt=""></figure>
    <h1>Заголовок</h1>
    <figure><img src="https://cdn.example/inline.png" alt=""></figure>
    <p>Первый абзац статьи, достаточно длинный для проверки.</p>`;
  const out = cleanupArticleBody(html, 'https://cdn.example/a', cover);
  assert.ok(!out.includes(cover), 'обложка осталась второй картинкой');
  assert.ok(out.includes('inline.png'), 'первая картинка статьи потеряна');
});

test('заголовок оказывается перед картинкой', () => {
  const html = '<figure><img src="https://cdn.example/cover.png" alt=""></figure><h1>Заголовок</h1><p>Текст статьи, который должен остаться на месте после чистки.</p>';
  const out = cleanupArticleBody(html, 'https://cdn.example/a');
  assert.ok(out.indexOf('<h1>') < out.indexOf('<figure>'), 'картинка по-прежнему выше заголовка: ' + out.slice(0, 120));
});

test('одиночная обложка без дубля остаётся', () => {
  const cover = 'https://cdn.example/cover.png';
  const html = `<h1>Заголовок</h1><figure><img src="${cover}" alt=""></figure><p>Текст статьи без других картинок.</p>`;
  const out = cleanupArticleBody(html, 'https://cdn.example/a', cover);
  assert.ok(out.includes(cover), 'единственная картинка удалена');
});
