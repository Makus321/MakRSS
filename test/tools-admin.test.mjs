// P3.8: админка, инструменты, .gitignore, дубли CSS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

test('P3.8: битая дата в админке не даёт «Invalid Date»', () => {
  const js = read('public/admin.js');
  assert.ok(js.includes('Number.isNaN(date.getTime())'), 'нет проверки даты');
});

test('P3.8: ключ Fever в таблице замаскирован, но доступен в блоке для клиентов', () => {
  const js = read('public/admin.js');
  assert.ok(js.includes('function maskKey('), 'нет маскирования');
  assert.ok(js.includes('esc(maskKey(user.apiKey))'), 'в таблице полный ключ');
  // Полный ключ остаётся только в блоке настройки клиентов.
  assert.ok(js.includes('ключ <code>${esc(user.apiKey ?? \'\')}</code>'), 'пропал блок с полным ключом');
});

test('P3.8: bump-version не accept-ит мусор в --set', () => {
  const js = read('tools/bump-version.mjs');
  assert.ok(js.includes('нужно положительное целое число'), 'нет проверки значения');
  assert.ok(js.includes('process.exit(1)'), 'не выходит с ошибкой');
});

test('P3.8: check-syntax без неиспользуемого импорта', () => {
  const js = read('tools/check-syntax.mjs');
  assert.ok(!js.includes('statSync'), 'импорт statSync остался');
});

test('P3.8: cdp-traffic использует существующее отладочное состояние', () => {
  const js = read('tools/cdp-traffic.mjs');
  assert.ok(!js.includes('__rssState'), 'остался несуществующий __rssState');
  assert.ok(js.includes('__rssDebug.state.data.items'), 'состояние не читается');
});

test('P3.8: .gitignore закрывает node_modules, временные и .env', () => {
  const ignore = read('.gitignore');
  for (const pattern of ['node_modules/', '*.tmp', '.env', '.env.*']) {
    assert.ok(ignore.split('\n').some((line) => line.trim() === pattern), 'нет правила: ' + pattern);
  }
});

test('P3.8: в CSS нет перекрытого правила ряда картинок', () => {
  const css = read('public/style.css');
  assert.ok(!/\.a-body \.img-row, \.comment-body \.img-row \{ align-items: center; \}/.test(css),
    'осталось правило, перекрытое ниже');
});
