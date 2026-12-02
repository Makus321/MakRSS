// Запуск без мигания: тема до отрисовки и отсутствие лишней перезагрузки.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const index = readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const sw = readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');

test('тема применяется до загрузки app.js', () => {
  const head = index.slice(0, index.indexOf('<body'));
  assert.ok(head.includes("localStorage.getItem('rss.prefs')"), 'настройки не читаются до отрисовки');
  assert.ok(head.includes('root.dataset.theme'), 'тема не выставляется заранее');
  assert.ok(head.includes('root.dataset.palette'), 'гамма не выставляется заранее');
  assert.ok(head.includes('root.dataset.bg'), 'фон не выставляется заранее');
  // Скрипт должен идти до подключения app.js и стилей.
  // Сам тег app.js стоит в конце документа — сравниваем позиции в целом файле.
  assert.ok(index.indexOf('root.dataset.theme') < index.indexOf('app.js?v='), 'скрипт темы подключён позже приложения');
});

test('метка версии оболочки совпадает с кэшем воркера', () => {
  const meta = /<meta name="shell-version" content="(\d+)">/.exec(index)?.[1];
  const cache = /const CACHE = 'rss-shell-v(\d+)'/.exec(sw)?.[1];
  assert.ok(meta, 'нет метки shell-version');
  assert.equal(meta, cache, 'метка и кэш разошлись');
});

test('страница не перезагружается, если уже на этой оболочке', () => {
  const start = app.indexOf("event.data.type === 'reload'");
  const block = app.slice(start, start + 900);
  assert.ok(block.includes("meta[name=\"shell-version\"]"), 'версия страницы не проверяется');
  assert.ok(block.includes('=== version) return;'), 'нет выхода без перезагрузки');
  assert.ok(block.indexOf('shellHere') < block.indexOf('location.reload()'), 'перезагрузка раньше проверки');
});