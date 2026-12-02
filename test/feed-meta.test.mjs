// P2.15: число комментариев, автор и сущности в адресах картинок.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed } from '../lib/feed.mjs';

const rss = (items) => `<?xml version="1.0"?><rss version="2.0" xmlns:slash="http://purl.org/rss/1.0/modules/slash/"
  xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel><title>Лента</title>${items}</channel></rss>`;

test('P2.15: пустое число комментариев не превращается в ноль', () => {
  const parsed = parseFeed(rss('<item><title>Пост</title><link>https://s.example.com/1</link></item>'), 'https://s.example.com/feed', 'f1');
  assert.equal(parsed.items[0].commentsCount, null, 'нет данных — должно быть null, а не 0');
});

test('P2.15: число из slash:comments читается', () => {
  const parsed = parseFeed(rss('<item><title>Пост</title><slash:comments>12</slash:comments></item>'), 'https://s.example.com/feed', 'f1');
  assert.equal(parsed.items[0].commentsCount, 12);
});

test('P2.15: автор «адрес (Имя)» показывается именем', () => {
  const parsed = parseFeed(rss('<item><title>Пост</title><author>ivan@example.com (Иван Петров)</author></item>'), 'https://s.example.com/feed', 'f1');
  assert.equal(parsed.items[0].author, 'Иван Петров');
});

test('P2.15: dc:creator важнее author', () => {
  const parsed = parseFeed(rss('<item><title>Пост</title><dc:creator>Пётр</dc:creator><author>a@b.c (Другой)</author></item>'), 'https://s.example.com/feed', 'f1');
  assert.equal(parsed.items[0].author, 'Пётр');
});

test('P2.15: сущности в адресе картинки раскодируются', () => {
  const parsed = parseFeed(rss(`<item><title>Пост</title><description><![CDATA[<img src="https://s.example.com/p.jpg?a=1&amp;b=2">]]></description></item>`), 'https://s.example.com/feed', 'f1');
  assert.equal(parsed.items[0].image, 'https://s.example.com/p.jpg?a=1&b=2');
});

test('P2.15: Atom-автор без <name>', () => {
  const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Лента</title>
    <entry><title>Пост</title><id>1</id><author>Просто Текст</author><updated>2026-12-01T10:00:00Z</updated>
    <content type="html">текст</content></entry></feed>`;
  const parsed = parseFeed(atom, 'https://s.example.com/atom', 'f2');
  assert.equal(parsed.items[0].author, 'Просто Текст');
});