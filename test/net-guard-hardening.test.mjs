// P2.4: safeFetch — блокировка адресов, разбор Location, заголовки, окно SVG.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isBlockedAddress } from '../lib/net-guard.mjs';
import { looksLikeSvg } from '../lib/media-types.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const guard = readFileSync(path.join(ROOT, 'lib/net-guard.mjs'), 'utf8');

test('P2.4: fec0::/10 (site-local) и IPv4-translated блокируются', () => {
  assert.equal(isBlockedAddress('fec0::1'), true, 'fec0::/10 не блокируется');
  assert.equal(isBlockedAddress('fe80::1'), true, 'link-local не блокируется');
  assert.equal(isBlockedAddress('::ffff:127.0.0.1'), true, 'IPv4-mapped не блокируется');
  // ::ffff:0:0:0/96 — это форма ::ffff:0:a.b.c.d, а не ::ffff:0:0:a.b.c.d.
  assert.equal(isBlockedAddress('::ffff:0:7f00:1'), true, 'IPv4-translated не блокируется');
  assert.equal(isBlockedAddress('::ffff:0:127.0.0.1'), true, 'IPv4-translated (точечная форма) не блокируется');
  assert.equal(isBlockedAddress('2001:4860:4860::8888'), false, 'публичный IPv6 заблокирован');
});

test('P2.4: кривой Location не превращается в 500', () => {
  const start = guard.indexOf('const location = response.headers.get');
  const block = guard.slice(start, start + 900);
  assert.ok(block.includes('try {'), 'разбор Location не обёрнут в try');
  assert.ok(block.includes("new SsrfError('плохой адрес перенаправления')"), 'нет понятной ошибки');
});

test('P2.4: заголовки нормализуются перед сравнением хостов', () => {
  assert.ok(guard.includes('function normalizeHeaders'), 'нет нормализации заголовков');
  assert.ok(guard.includes('Object.fromEntries(new Headers(input))'), 'заголовки не приводятся через Headers');
  assert.ok(guard.includes('rest.headers = normalizeHeaders(rest.headers)'), 'safeFetch не нормализует заголовки');
});

test('P2.4: свой signal не заменяется таймаутом (иначе рвётся видео)', () => {
  assert.ok(guard.includes('const signal = rest.signal ?? AbortSignal.timeout(timeoutMs)'),
    'таймаут должен применяться только без внешнего signal');
});

test('P2.4: окно распознавания SVG — 4 КБ', () => {
  const long = `<?xml version="1.0"?>${'<!-- комментарий -->'.repeat(40)}<svg xmlns="http://www.w3.org/2000/svg"></svg>`;
  assert.equal(looksLikeSvg('application/octet-stream', 'https://example.com/x', Buffer.from(long)), true,
    'SVG с длинной шапкой не распознан');
  const media = readFileSync(path.join(ROOT, 'lib/media-types.mjs'), 'utf8');
  assert.ok(media.includes('buffer.slice(0, 4096)'), 'окно не расширено');
});