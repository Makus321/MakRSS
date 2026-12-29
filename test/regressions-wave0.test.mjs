// Волна 0 аудита 2026-12-01: три регрессии, которые ломали уже сданное.
//
// Проверки статические (читаем исходники): в тестах проекта нет DOM, а все три
// дефекта — в местах, которые нельзя дёрнуть без браузера. Живая проверка —
// пробами в браузере; здесь фиксируем сами правила, чтобы их не откатили.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const app = read('public/app.js');
const core = read('reader-core.mjs');

test('P1.31: обработчик ошибок не удаляет превью, у которого есть заглушка', () => {
  // capture-обработчик срабатывает раньше fallbackThumbs() и вырезал <img> из DOM,
  // поэтому иконка ленты не подставлялась, а повторная загрузка не запускалась.
  // 29.12: обработчик больше не трогает превью вообще (заглушку ставит renderList;
  // раньше после подстановки буквы data-fallback снимался, и повторная ошибка
  // доходила сюда — img.remove() — буква-заглушка исчезала).
  const handler = /if \(img\.dataset\.thumb\) \{[\s\S]{0,900}?\n    \}/.exec(app)?.[0] ?? '';
  assert.ok(handler, 'не найден обработчик data-thumb');
  const code = handler.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.ok(!code.includes('img.remove()'), 'обработчик снова удаляет превью');
  assert.match(code, /return/);
});

test('P1.32: фоновые обновления карточек разрешены, кроме читаемой карточки', () => {
  // Раньше стояло `if (background && state.listFrozen) return false;`, и так как
  // listFrozen выставляется на каждой отрисовке, счётчики и обложки не обновлялись.
  // 28.12: ещё и не трогаем фон, пока читают комментарии (перерисовка сдвигала текст).
  assert.match(app, /const backgroundBlocked = \(\) => \(state\.listFrozen && listSelectionActive\(\)\) \|\| commentsOpen\(\);/);
  assert.ok(app.includes('function cardInFocus()'), 'нет правила про читаемую карточку');
  assert.doesNotMatch(app, /if \(background && state\.listFrozen\) return false;/);
  // Оба места (комментарии и карточка) должны пользоваться новым правилом.
  const guards = app.match(/if \(background && backgroundBlocked\(id\)\) return false;/g) ?? [];
  assert.equal(guards.length, 2);
});

test('P2.12: расширение .svg определяется по настоящей точке', () => {
  // Было /\.svg$/ без экранирования точки — совпадало с чем угодно вида «?svg».
  assert.ok(core.includes("if (/\\.svg$/i.test(pathname)) ext = '.svg';"), 'точка должна быть экранирована');
  assert.ok(!core.includes("if (/.svg$/i.test(pathname)) ext = '.svg';"), 'старый вариант без экранирования не должен вернуться');
});

test('P2.12: миниатюры отдаются с nosniff', () => {
  const thumbs = core.slice(core.indexOf('async function serveThumb'), core.indexOf('// --------------------------------------------------------- картинки статей'));
  const webp = thumbs.match(/res\.writeHead\(200, \{ 'content-type': 'image\/webp'[^}]*\}/g) ?? [];
  assert.ok(webp.length >= 2, 'ожидались обе ветки webp в serveThumb');
  for (const line of webp) assert.match(line, /NOSNIFF/);
});

test('P2.12: нет открытого редиректа на адрес картинки из статьи', () => {
  assert.doesNotMatch(core, /location: source, 'cache-control': 'no-store'/);
  assert.match(core, /миниатюра недоступна/);
});
