// P2.29: страница «нет связи» — один запрос за раз, таймеры отменяются.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const page = readFileSync(path.join(ROOT, 'public/offline.html'), 'utf8');
const script = page.slice(page.indexOf('<script>'), page.indexOf('</script>'));

test('P2.29: одновременно идёт только одна проверка', () => {
  assert.ok(script.includes('if (inFlight) return;'), 'нет защиты от параллельных проверок');
  assert.ok(script.includes('inFlight = controller;'), 'запрос не запоминается');
  assert.ok(script.includes('if (inFlight === controller) inFlight = null;'), 'состояние не сбрасывается');
});

test('P2.29: таймер первой проверки сохраняется и отменяется', () => {
  assert.ok(script.includes('let starter = null;'), 'таймер первой проверки не сохраняется');
  assert.ok(script.includes('starter = setTimeout(check, 600);'), 'первая проверка не запоминается');
  const click = script.slice(script.indexOf("button.addEventListener('click'"), script.indexOf("window.addEventListener('online'"));
  assert.ok(click.includes('clearTimeout(starter);'), 'кнопка не отменяет первую проверку');
  const online = script.slice(script.indexOf("window.addEventListener('online'"), script.indexOf("window.addEventListener('pagehide'"));
  assert.ok(online.includes('clearTimeout(starter);'), 'событие online не отменяет первую проверку');
});

test('P2.29: незавершённый запрос прерывается при уходе со страницы', () => {
  assert.ok(script.includes("window.addEventListener('pagehide'"), 'нет обработчика pagehide');
  assert.ok(script.includes('inFlight?.abort()'), 'запрос не прерывается');
});

test('P2.29: таймаут запроса снимается в finally', () => {
  assert.ok(script.includes('} finally {'), 'нет finally');
  const fin = script.slice(script.indexOf('} finally {'), script.indexOf('} finally {') + 160);
  assert.ok(fin.includes('clearTimeout(timeout)'), 'таймаут не снимается');
});
