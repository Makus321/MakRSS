// P2.27: сервис-воркер — устойчивость флага, waitUntil, редиректы, подрезка кэша.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sw = readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');

test('P2.27: флаг обновления переживает выгрузку воркера', () => {
  assert.ok(sw.includes('META_CACHE'), 'нет кэша для служебных меток');
  assert.ok(sw.includes('async function markUpdate'), 'флаг не сохраняется');
  assert.ok(sw.includes('async function takeUpdateMark'), 'флаг не читается');
  const activate = sw.slice(sw.indexOf("addEventListener('activate'"));
  assert.ok(activate.includes('await takeUpdateMark()'), 'activate не читает сохранённый флаг');
  assert.ok(activate.includes('if (!wasUpdate) return;'), 'используется старый флаг из памяти');
});

test('P2.27: записи в кэш привязаны к waitUntil', () => {
  for (const name of ['negativeCache', 'shellFirst', 'cacheFirst']) {
    const fn = sw.slice(sw.indexOf('async function ' + name), sw.indexOf('async function ' + name) + 1400);
    assert.ok(fn.includes('event?.waitUntil'), 'нет waitUntil в ' + name);
  }
  // Каждая запись должна быть либо awaited, либо обещанием в переменной,
  // которую затем отдают в waitUntil.
  for (const line of sw.split('\n').filter((row) => row.includes('cache.put('))) {
    const ok = /await cache\.put\(/.test(line)
      || /(const|let)\s+\w+\s*=\s*(async \(\) => \{)?\s*cache\.put\(/.test(line)
      || /write\(/.test(line);
    assert.ok(ok, 'запись без ожидания: ' + line.trim());
  }
});

test('P2.27: negativeCache подрезает кэш значков', () => {
  const fn = sw.slice(sw.indexOf('async function negativeCache'), sw.indexOf('async function shellFirst'));
  assert.ok(fn.includes('trimMedia(cache)'), 'кэш значков растёт без предела');
});

test('P2.27: редирект не попадает в кэш оболочки', () => {
  const fn = sw.slice(sw.indexOf('async function shellFirst'), sw.indexOf('async function dropOldVersions'));
  assert.ok(fn.includes('!fresh.redirected'), 'кэшируется ответ после редиректа');
});

test('P2.27: события передаются в помощники', () => {
  for (const call of ['negativeCache(request, MEDIA_CACHE, event)', 'cacheFirst(request, MEDIA_CACHE, event)', 'shellFirst(request, event)']) {
    assert.ok(sw.includes(call), 'нет вызова: ' + call);
  }
});
