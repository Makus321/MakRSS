// P0.3 + P0.4: строгий серверный санитайзер и очистка комментариев.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeHtml } from '../lib/readability.mjs';
import { sanitizeThreads } from '../lib/comments.mjs';

const BASE = 'https://example.com/article';

const clean = (html) => sanitizeHtml(html, BASE);

test('неизвестные и «странные» имена тегов не проносят обработчики', () => {
  // Было: регэксп тегов не матчил имена с «_» и «:», и on*-атрибуты выживали.
  assert.equal(clean('<x_y tabindex="1" autofocus onfocus="alert(1)">текст</x_y>').includes('onfocus'), false);
  assert.equal(clean('<a:b onclick="alert(1)">клик</a:b>').includes('onclick'), false);
  assert.equal(clean('<p onmouseover="alert(1)">абзац</p>').includes('onmouseover'), false);
});

test('закрывающий тег с пробелом не оставляет содержимое опасного блока', () => {
  const out = clean('<svg><script>alert(1)</script><circle onload="x"/></svg ><p>после</p>');
  assert.ok(!/svg|script|onload/i.test(out), 'в выводе остался опасный блок: ' + out);
  assert.ok(out.includes('после'));
});

test('схемы ссылок и картинок проверяются', () => {
  assert.ok(!clean('<a href="javascript:alert(1)">x</a>').includes('javascript'));
  assert.ok(!clean('<a href=" JaVaScRiPt:alert(1)">x</a>').includes('alert'));
  assert.ok(!clean('<img src="data:text/html,<script>alert(1)</script>">').includes('data:text'));
  assert.ok(!clean('<img src="data:image/svg+xml,<svg onload=alert(1)>">').includes('svg+xml'));
  assert.ok(!clean('<div style="background:url(javascript:alert(1))">x</div>').includes('javascript'));
  assert.ok(clean('<img src="https://cdn.example.com/a.jpg">').includes('https://cdn.example.com/a.jpg'));
});

test('srcset собирается только из http(s)', () => {
  const out = clean('<img srcset="javascript:alert(1) 1x, https://ok.example/a.jpg 2x">');
  assert.ok(!out.includes('javascript'));
  assert.ok(out.includes('https://ok.example/a.jpg 2x'));
});

test('опасные контейнеры вырезаются вместе с содержимым', () => {
  for (const html of [
    '<iframe src="https://evil.example/"></iframe>текст',
    '<form action="/x"><input value="y">текст</form>',
    '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>',
    '<template><img src=x onerror=alert(1)></template>текст',
  ]) {
    const out = clean(html);
    assert.ok(!/iframe|form|input|math|template|onerror/i.test(out), 'не вычищено: ' + out);
  }
});

test('обычная разметка статьи остаётся', () => {
  const html = '<p>Абзац <strong>жирный</strong> и <a href="/next">ссылка</a></p>'
    + '<figure><img src="/pic.jpg" alt="подпись" width="800" height="600"></figure>'
    + '<blockquote>цитата</blockquote><ul><li>пункт</li></ul><h2>Заголовок</h2><pre><code>код</code></pre>';
  const out = clean(html);
  for (const tag of ['<p>', '<strong>', '<figure>', '<blockquote>', '<ul>', '<li>', '<h2>', '<pre>', '<code>']) {
    assert.ok(out.includes(tag), 'потерян тег ' + tag + ' в ' + out);
  }
  assert.ok(out.includes('href="https://example.com/next"'), 'ссылка не стала абсолютной');
  assert.ok(out.includes('src="https://example.com/pic.jpg"'), 'картинка не стала абсолютной');
  // Размеры картинки сохраняются: по ним фильтр отличает значок 16×16 от иллюстрации.
  assert.ok(out.includes('width="800"'), 'размер картинки потерян');
  assert.ok(!out.includes('style='), 'атрибут style не должен проходить');
});

test('комментарии чистятся рекурсивно для всех провайдеров', () => {
  const threads = [{
    id: '1',
    html: '<script>alert(1)</script><p onclick="x">первый</p>',
    children: [{ id: '2', html: '<a href="javascript:alert(1)">ответ</a>', children: [] }],
  }];
  const out = sanitizeThreads(threads, 'https://habr.com/ru/articles/1/');
  assert.ok(!/script|onclick|javascript/i.test(out[0].html), 'не очищен корень: ' + out[0].html);
  assert.ok(out[0].html.includes('первый'));
  assert.ok(!out[0].children[0].html.includes('javascript'), 'не очищен ответ');
});