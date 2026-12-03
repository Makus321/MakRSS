// P2.17: разбор XML — прототипы, регистр тегов, самозакрытие, сущности.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseXml, decodeEntities, serializeChildren, child, text } from '../lib/xml.mjs';

test('P2.17: атрибуты не меняют прототип объекта', () => {
  const doc = parseXml('<rss><item __proto__="evil" constructor="bad" ok="1">x</item></rss>');
  const item = child(child(doc, 'rss'), 'item');
  assert.ok(item, 'элемент не разобран');
  assert.equal(Object.getPrototypeOf(item.attrs), null, 'attrs с прототипом');
  assert.equal(item.attrs['__proto__'], 'evil', 'атрибут потерян');
  assert.equal(item.attrs.ok, '1');
  // Прототип самого объекта не должен «поехать».
  assert.equal({}.polluted, undefined);
});

test('P2.17: закрывающий тег не зависит от регистра', () => {
  const doc = parseXml('<root><DIV>внутри</DIV><p>после</p></root>');
  const div = child(child(doc, 'root'), 'div');
  assert.ok(div, 'блок не найден');
  assert.equal(text(div), 'внутри');
  // «после» должно оказаться в root, а не внутри div.
  const root = child(doc, 'root');
  // Пробелов в разметке нет — текст склеивается без них; главное, что «после»
  // не оказалось внутри div.
  assert.equal(text(root), 'внутрипосле');
  assert.equal(text(div), 'внутри');
});

test('P2.17: самозакрывающийся тег со пробелом перед «>»', () => {
  const doc = parseXml('<root><item a="1" /><b>2</b></root>');
  const item = child(child(doc, 'root'), 'item');
  assert.ok(item, 'элемент не разобран');
  assert.equal(item.children.length, 0, 'самозакрывающийся тег получил детей');
  assert.equal(text(child(child(doc, 'root'), 'b')), '2');
});

test('P2.17: атрибуты при сериализации экранируются', () => {
  const doc = parseXml('<root><a href="http://x/?a=1&amp;b=2" title="кавычка&quot;тут">т</a></root>');
  const html = serializeChildren(doc);
  assert.ok(html.includes('&amp;b=2'), 'амперсанд не экранирован: ' + html);
  assert.ok(html.includes('&quot;тут'), 'кавычка не экранирована: ' + html);
  assert.ok(!/href="[^"]*&(?!amp;|quot;|lt;)/.test(html), 'остался «сырой» амперсанд');
});

test('P2.17: половинки суррогатной пары не декодируются', () => {
  assert.equal(decodeEntities('&#xD800;'), '&#xD800;');
  assert.equal(decodeEntities('&#xDFFF;'), '&#xDFFF;');
  assert.equal(decodeEntities('&#128512;'), '😀');
  assert.equal(decodeEntities('&amp;'), '&');
});