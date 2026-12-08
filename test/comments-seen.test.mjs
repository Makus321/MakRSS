// Отметки прочитанных комментариев: набор id на статью, а не «до id N».
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendSeenIds, collectNewIds, allCommentIds, normaliseSeenIds, SEEN_IDS_LIMIT,
} from '../lib/comments-seen.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Дерево как у Хабра: корни со вложенными ответами. */
const tree = [
  { id: 100, children: [{ id: 101, children: [] }] },
  { id: 200, children: [{ id: 400, children: [] }] },
  { id: 300, children: [] },
];

test('новыми считаются только непросмотренные комментарии', () => {
  // Прочитали один комментарий из середины ветки — остальные остались новыми.
  const seen = [200];
  const fresh = collectNewIds(tree, seen);
  assert.deepEqual(fresh.sort(), ['100', '101', '300', '400']);
});

test('прочитанное в разных ветках не гасит остальные', () => {
  const right = collectNewIds(tree, [100, 400]);
  assert.ok(!right.includes('100'), 'просмотренный остался новым');
  assert.ok(!right.includes('400'), 'просмотренный ответ остался новым');
  assert.deepEqual(right.sort(), ['101', '200', '300']);
});

test('пустой набор + старая отметка работают как раньше', () => {
  // Пока набор не заполнен, действует прежняя отметка «до id N» — иначе после
  // обновления все старые комментарии вспыхнули бы снова.
  const fresh = collectNewIds(tree, [], 200);
  assert.deepEqual(fresh.sort(), ['300', '400']);
  // Без отметки «новых» не показывает сам маршрут (hasSeen): функция лишь
  // отдаёт всё, что не прочитано.
  assert.equal(collectNewIds(tree, [], 0).length, 5);
});

test('appendSeenIds добавляет и не двигает отметку назад', () => {
  const item = {};
  appendSeenIds(item, [300, 100]);
  assert.deepEqual(item.commentsSeenIds, [100, 300]);
  assert.equal(item.commentsSeenMaxId, 300);
  appendSeenIds(item, [200]);
  assert.deepEqual(item.commentsSeenIds, [100, 200, 300]);
  assert.equal(item.commentsSeenMaxId, 300);
  // Отметка «до id» не откатывается, даже если пришёл меньший id.
  appendSeenIds(item, [50]);
  assert.equal(item.commentsSeenMaxId, 300);
});

test('повторная отметка не дублирует id', () => {
  const item = { commentsSeenIds: [100, 200] };
  const result = appendSeenIds(item, [200, 200, '300']);
  assert.deepEqual(item.commentsSeenIds, [100, 200, 300]);
  assert.equal(result.added, 1);
  assert.equal(result.total, 3);
});

test('мусор в id отбрасывается', () => {
  assert.deepEqual(normaliseSeenIds([1, '2', -3, 0, NaN, null, 'x', 2.7]), [1, 2]);
  const item = {};
  appendSeenIds(item, [null, undefined, -5, 'abc']);
  assert.deepEqual(item.commentsSeenIds, []);
});

test('набор ограничен по размеру: остаются самые новые', () => {
  const item = {};
  const many = Array.from({ length: SEEN_IDS_LIMIT + 50 }, (_, i) => i + 1);
  appendSeenIds(item, many);
  assert.equal(item.commentsSeenIds.length, SEEN_IDS_LIMIT);
  assert.equal(item.commentsSeenIds.at(-1), SEEN_IDS_LIMIT + 50);
  assert.equal(item.commentsSeenIds[0], 51);
});

test('allCommentIds собирает всё дерево — для кнопки «отметить всё»', () => {
  assert.deepEqual(allCommentIds(tree).sort((a, b) => a - b), [100, 101, 200, 300, 400]);
});

test('ядро хранит набор в самой статье и переносит его при обновлении ленты', () => {
  const core = readFileSync(path.join(ROOT, 'reader-core.mjs'), 'utf8');
  assert.ok(core.includes("from './lib/comments-seen.mjs'"), 'нет импорта помощников');
  assert.ok(core.includes('appendSeenIds(found.item, incoming)'), 'отметка не сохраняется в статью');
  assert.ok(core.includes('collectNewIds(payload.threads, seenIds, legacyMax)'), 'новые считаются не по набору');
  assert.ok(core.includes('meta.commentsSeenIds = prev.commentsSeenIds'), 'набор теряется при обновлении ленты');
  // Отметки живут в статье: удалили статью при чистке — ушли и они.
  assert.ok(!/db\.commentsSeen/.test(core), 'появилось отдельное хранилище отметок');
});

test('клиент отмечает только видимые комментарии', () => {
  const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  assert.ok(app.includes('const visibleIds = [];'), 'трекер не собирает список видимых');
  assert.ok(app.includes('const fresh = visibleIds.filter'), 'нет фильтра по новизне');
  assert.ok(app.includes("markCommentsSeen(id, fresh, { silent: true })"), 'отмечается не список, а максимум');
  assert.ok(!app.includes('visibleMax'), 'осталась логика «одного максимума»');
  assert.match(app, /api\('\/api\/comments\/seen', \{[\s\S]{0,80}ids:/, 'запрос идёт без списка id');
});


test('пустая отметка не делает список новых пустым', () => {
  const core = readFileSync(new URL('../reader-core.mjs', import.meta.url), 'utf8');
  const api = core.slice(core.indexOf("if (route === 'GET /api/comments')"), core.indexOf("if (route === 'POST /api/comments/seen')"));
  // Раньше здесь стояло «если отметок нет — новых нет», и отметить было нечего:
  // отметка не сохранялась ни разу.
  assert.ok(!/hasSeen \? collectNewIds/.test(api), 'список новых снова зависит от наличия отметки');
  assert.ok(api.includes('newIds: collectNewIds('), 'новые не отдаются');
});

test('первый заход не подсвечивает всё, но отметки ставятся', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes('const hasMarks = Number(loaded.seenCount) > 0;'), 'нет флага «отметки уже есть»');
  assert.ok(app.includes('const isNew = (hasMarks && newSet.has('), 'подсветка не учитывает первый заход');
  // Прокрутка отмечает всё, что попало на экран и ещё не отмечено.
  const tracker = app.slice(app.indexOf('function trackCommentsProgress'), app.indexOf("document.getElementById('list')?.addEventListener('scroll'"));
  assert.ok(tracker.includes('markCommentsSeen(id, fresh, { silent: true })'), 'прокрутка не сохраняет отметку');
});


test('отметки переживают ротацию витрины «Читают сейчас»', () => {
  const habr = readFileSync(new URL('../lib/habr-now.mjs', import.meta.url), 'utf8');
  const list = habr.slice(habr.indexOf('export const HABR_NOW_KEEP_META'), habr.indexOf('];', habr.indexOf('export const HABR_NOW_KEEP_META')));
  assert.ok(list.includes("'commentsSeenIds'"), 'набор прочитанных не сохраняется при ротации');
  assert.ok(list.includes("'commentsSeenMaxId'"), 'старая отметка не сохраняется');
  assert.ok(list.includes("'commentsSeenCount'"), 'счётчик просмотренных не сохраняется');
});
