// P0.10: правила клиентского санитайзера (проверяются статически — в тестах нет DOM).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');

test('атрибуты разбираются по белому списку, а не по чёрному', () => {
  assert.ok(app.includes('const urlAttrs = name === \'href\''), 'нет разбора URL-атрибутов по тегам');
  // Старый чёрный список с выживанием class/id/name не должен вернуться.
  assert.ok(!app.includes("if (name.startsWith('data-') && name !== 'data-rss-embed')"), 'вернулся чёрный список атрибутов');
});

test('внутренние адреса ограничены известными эндпоинтами', () => {
  assert.ok(app.includes('/^\\/api\\/(media\\?|img\\?u=|video\\?u=|thumb\\?id=|favicon\\?f=)/'), 'нет списка внутренних адресов');
  assert.ok(!app.includes("const internal = value.startsWith('/api/');"), 'вернулась проверка по префиксу /api/');
});

test('плеер открывается в песочнице и без referrer', () => {
  const frame = app.indexOf("frame.setAttribute('sandbox'");
  assert.ok(frame > 0, 'нет sandbox у плеера');
  assert.ok(app.includes("frame.setAttribute('referrerpolicy', 'no-referrer')"), 'нет referrerpolicy');
});

test('данные плеера проверяются по схеме и хостингу', () => {
  const block = app.slice(app.indexOf("if (name === 'data-rss-embed')"), app.indexOf('if (!urlAttrs.includes'));
  assert.ok(block.includes('safeHttpUrl(value)'), 'адрес плеера не проверяется по схеме');
  assert.ok(block.includes('PLAYER_HOSTS.test'), 'хостинг плеера не проверяется');
});

test('класс плеера ставится после очистки разметки', () => {
  const tail = app.slice(app.indexOf('function sanitize(html'));
  assert.ok(tail.includes("for (const box of root.querySelectorAll('[data-rss-embed]')) box.classList.add('embed-box');"),
    'бокс плеера может остаться без класса');
});