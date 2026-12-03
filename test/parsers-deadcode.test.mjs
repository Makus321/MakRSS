// P3.7: мёртвый код парсеров и единый разбор сущностей.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeEntities, parseXml, child, text } from '../lib/xml.mjs';
import { htmlToText, parseFeed } from '../lib/feed.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const feed = readFileSync(path.join(ROOT, 'lib/feed.mjs'), 'utf8');
const comments = readFileSync(path.join(ROOT, 'lib/comments.mjs'), 'utf8');

test('P3.7: разбор сущностей один, второй реализации нет', () => {
  assert.ok(!feed.includes('function decodeHtmlEntities'), 'дубль декодера остался');
  assert.ok(feed.includes('decodeEntities('), 'feed.mjs не использует общий декодер');
});

test('P3.7: типографские мнемоники раскрываются', () => {
  assert.equal(decodeEntities('&mdash;'), '—');
  assert.equal(decodeEntities('&laquo;текст&raquo;'), '«текст»');
  assert.equal(decodeEntities('&hellip;'), '…');
  assert.equal(decodeEntities('&nbsp;'), '\u00a0');
  // Неизвестная мнемоника остаётся как есть.
  assert.equal(decodeEntities('&unknown;'), '&unknown;');
});

test('P3.7: htmlToText раскрывает сущности после снятия тегов', () => {
  assert.equal(htmlToText('<p>std::vector&lt;int&gt;</p>'), 'std::vector<int>');
  assert.equal(htmlToText('<p>A&nbsp;&mdash; B</p>'), 'A — B');
});

test('P3.7: в atomContent нет недостижимой ветки type="text"', () => {
  const at = feed.indexOf('function atomContent');
  const fn = feed.slice(at, feed.indexOf('function rssLink', at) > 0 ? feed.indexOf('function rssLink', at) : at + 2600);
  assert.equal((fn.match(/type === 'text'/g) || []).length, 1, 'ветка type="text" продублирована');
});

test('P3.7: недостижимый загрузчик WordPress удалён', () => {
  assert.ok(!comments.includes('loadWpComments'), 'остался недостижимый загрузчик');
  assert.ok(!comments.includes('WP_API'), 'осталась константа без потребителей');
  assert.ok(!comments.includes("provider: 'wordpress'"), 'остался неподключённый провайдер');
});

test('P3.7: разбор Atom с типом text не ломается', () => {
  const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Л</title>
    <entry><title>П</title><id>1</id><updated>2026-12-01T10:00:00Z</updated>
    <content type="text">код a &lt; b и c &gt; d</content></entry></feed>`;
  const parsed = parseFeed(atom, 'https://example.com/atom', 'f');
  assert.equal(parsed.items.length, 1);
  assert.match(parsed.items[0].content, /&lt; b/);
  assert.match(parsed.items[0].content, /&gt; d/);
});
