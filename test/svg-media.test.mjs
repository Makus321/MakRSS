// SVG в медиа-прокси: распознавание и очистка.
import test from 'node:test';
import assert from 'node:assert/strict';
import { looksLikeSvg, sanitizeSvg } from '../lib/media-types.mjs';

test('SVG распознаётся и без типа image/svg+xml', () => {
  // habrastorage отдаёт SVG как application/octet-stream — раньше такие
  // картинки отбрасывались как «не картинка».
  assert.equal(looksLikeSvg('application/octet-stream', 'https://habrastorage.org/a/b.svg', null), true);
  assert.equal(looksLikeSvg('', 'https://example.com/x.svg?v=2', null), true);
  assert.equal(looksLikeSvg('image/png', 'https://example.com/x.png', null), false);
  const buffer = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>');
  assert.equal(looksLikeSvg('application/octet-stream', 'https://example.com/x', buffer), true);
});

test('скрипты и обработчики из SVG вырезаются', () => {
  const svg = '<svg onload="alert(1)"><script>alert(2)</script><rect width="10" height="10" onclick="evil()"/></svg>';
  const clean = sanitizeSvg(svg);
  assert.doesNotMatch(clean, /<script/i);
  assert.doesNotMatch(clean, /onload/i);
  assert.doesNotMatch(clean, /onclick/i);
  assert.match(clean, /<rect/);
});

test('javascript: в ссылках не остаётся', () => {
  const svg = '<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>';
  const clean = sanitizeSvg(svg);
  assert.doesNotMatch(clean, /javascript:/i);
});

test('встроенные документы вырезаются', () => {
  const svg = '<svg><foreignObject><body><script>alert(1)</script></body></foreignObject><image href="https://x/y.png"/></svg>';
  const clean = sanitizeSvg(svg);
  assert.doesNotMatch(clean, /foreignObject/i);
  assert.match(clean, /<image/);
});

test('обычный SVG остаётся целым', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0 L10 10" fill="red"/></svg>';
  const clean = sanitizeSvg(svg);
  assert.match(clean, /<path/);
  assert.match(clean, /viewBox="0 0 10 10"/);
});
