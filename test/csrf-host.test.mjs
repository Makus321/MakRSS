// P2.3: сравнение Origin и Host не должно зависеть от регистра и порта по умолчанию.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isCrossSiteRequest, normalizeHost } from '../lib/csrf.mjs';

const post = (headers) => ({ method: 'POST', headers });

test('P2.3: регистр хоста не делает запрос чужим', () => {
  assert.equal(isCrossSiteRequest(post({ origin: 'https://Example.COM', host: 'example.com' })), false);
  assert.equal(isCrossSiteRequest(post({ origin: 'https://example.com', host: 'Example.Com' })), false);
});

test('P2.3: порт по умолчанию не считается отличием', () => {
  assert.equal(isCrossSiteRequest(post({ origin: 'https://example.com', host: 'example.com:443' })), false);
  assert.equal(isCrossSiteRequest(post({ origin: 'https://example.com:443', host: 'example.com' })), false);
  assert.equal(isCrossSiteRequest(post({ origin: 'http://example.com:80', host: 'example.com' })), false);
  assert.equal(isCrossSiteRequest(post({ origin: 'http://example.com', host: 'example.com:80' })), false);
  // Точка в конце имени — тот же адрес.
  assert.equal(isCrossSiteRequest(post({ origin: 'https://example.com', host: 'example.com.' })), false);
});

test('P2.3: нестандартный порт по-прежнему отличает сайт', () => {
  assert.equal(isCrossSiteRequest(post({ origin: 'https://example.com:8443', host: 'example.com' })), true);
  assert.equal(isCrossSiteRequest(post({ origin: 'http://127.0.0.1:8787', host: '127.0.0.1:8787' })), false);
});

test('P2.3: чужой хост остаётся чужим', () => {
  assert.equal(isCrossSiteRequest(post({ origin: 'https://evil.example', host: 'rss.example.com' })), true);
  assert.equal(isCrossSiteRequest(post({ origin: 'https://rss.example.com', host: 'evil.example' })), true);
});

test('P2.3: прокси подставляет адрес в x-forwarded-host', () => {
  assert.equal(isCrossSiteRequest(post({
    origin: 'https://rss.example.com',
    host: '127.0.0.1:8787',
    'x-forwarded-host': 'rss.example.com, 127.0.0.1',
  })), false);
});

test('P2.3: запросы без Origin и чужие GET не блокируются', () => {
  assert.equal(isCrossSiteRequest(post({ host: 'example.com' })), false);
  assert.equal(isCrossSiteRequest({ method: 'GET', headers: { origin: 'https://evil.example', host: 'example.com' } }), false);
});

test('P2.3: cross-site по браузерному заголовку', () => {
  assert.equal(isCrossSiteRequest(post({ 'sec-fetch-site': 'cross-site', host: 'example.com' })), true);
});

test('P2.3: normalizeHost убирает регистр, точку и порт по умолчанию', () => {
  assert.equal(normalizeHost('Example.COM:443', 'https:'), 'example.com');
  assert.equal(normalizeHost('example.com.', 'https:'), 'example.com');
  assert.equal(normalizeHost('example.com:8443', 'https:'), 'example.com:8443');
  assert.equal(normalizeHost('', 'https:'), '');
});