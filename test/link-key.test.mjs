// P2.6: ключ ссылки — регистр только у хоста, порт учитывается.
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkKey } from '../lib/read-link.mjs';

test('хост сравнивается без учёта регистра и www', () => {
  assert.equal(linkKey('https://Habr.com/ru/articles/1/'), linkKey('https://habr.com/ru/articles/1'));
  assert.equal(linkKey('https://www.habr.com/ru/articles/1'), linkKey('https://habr.com/ru/articles/1'));
});

test('путь чувствителен к регистру', () => {
  assert.notEqual(linkKey('https://site.com/Article/1'), linkKey('https://site.com/article/1'),
    'разные страницы склеились в один ключ');
});

test('порт входит в ключ', () => {
  assert.notEqual(linkKey('https://site.com:8443/a'), linkKey('https://site.com/a'));
  assert.equal(linkKey('https://site.com:8443/a'), linkKey('https://site.com:8443/a/'));
});

test('схема и хвостовой слэш не важны, query важен', () => {
  assert.equal(linkKey('http://site.com/a/'), linkKey('https://site.com/a'));
  assert.notEqual(linkKey('https://site.com/a?x=1'), linkKey('https://site.com/a?x=2'));
});

test('не-http адреса и мусор отбрасываются', () => {
  assert.equal(linkKey('javascript:alert(1)'), '');
  assert.equal(linkKey('не ссылка'), '');
  assert.equal(linkKey(''), '');
});