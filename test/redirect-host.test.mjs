// P0.2: домен для перевода http → https берётся только из настройки.
//
// Раньше при пустом PUBLIC_HOST адрес собирался из клиентского заголовка Host:
// запрос «Host: evil.com» получал кэшируемый 301 на чужой сайт (open redirect).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redirectHost } from '../lib/redirect-host.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

test('домен берётся из настройки', () => {
  assert.equal(redirectHost('rss.letsplay.today'), 'rss.letsplay.today');
  assert.equal(redirectHost('  rss.letsplay.today  '), 'rss.letsplay.today');
  assert.equal(redirectHost('https://rss.letsplay.today/'), 'rss.letsplay.today');
  assert.equal(redirectHost('rss.letsplay.today:8443'), 'rss.letsplay.today');
});

test('пустая настройка не даёт домена: редирект выключается', () => {
  assert.equal(redirectHost(''), null);
  assert.equal(redirectHost('   '), null);
  assert.equal(redirectHost(undefined), null);
  assert.equal(redirectHost(null), null);
});

test('чужие адреса и мусор не превращаются в домен', () => {
  for (const value of ['evil.com/path', 'evil.com?x=1', 'java\nscript:alert(1)', 'a b', 'http://', '<script>']) {
    assert.equal(redirectHost(value), null, value);
  }
});

test('server.mjs не строит редирект из заголовка Host', () => {
  const server = read('server.mjs');
  assert.ok(server.includes('const hostname = redirectHost(process.env.PUBLIC_HOST);'));
  // Старая конструкция с подстановкой Host не должна вернуться.
  assert.ok(!server.includes('configured || host'));
});
