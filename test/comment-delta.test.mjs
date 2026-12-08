// «+N» у счётчика: у открытой статьи — по реальным новым комментариям.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const fn = (() => {
  const start = app.indexOf('function commentDelta(item)');
  assert.ok(start > 0, 'не найдена commentDelta');
  return app.slice(start, app.indexOf('\n}', start));
})();

test('«+N» держится на разнице «на сайте минус отмечено»', () => {
  assert.ok(fn.includes('total - seen'), 'пропала оценка по разнице счётчиков');
  assert.ok(fn.includes('seen > 0'), 'нет защиты от нулевой отметки');
  // Стабильная разница должна проверяться раньше временного списка новых:
  // прокрутка отмечает их, и «+N» исчезал, хотя непрочитанные оставались.
  assert.ok(fn.indexOf('total - seen') < fn.indexOf('loaded.newIds'),
    'снова сначала берётся временный список новых');
});

test('без отметок показываем число новых среди загруженных', () => {
  assert.ok(fn.includes('state.comments.get(item.id)'), 'не учитывается загруженный список');
  assert.ok(fn.includes('(loaded.newIds ?? []).length'), 'число новых берётся не из newIds');
});

test('счётчик выравнивается, когда новых нет и догрузки не осталось', () => {
  const start = app.indexOf('Новых по id нет, а счётчик сайта больше');
  const block = app.slice(start, start + 1400);
  assert.ok(block.includes('noMorePages'), 'нет проверки «страниц больше нет»');
  assert.ok(block.includes('refreshCommentChip(id)'), 'значок не обновляется после выравнивания');
  assert.ok(!block.includes('seenMax >= shownMax'), 'осталась зависимость от отметки по id');
});

test('pageNow используется только после объявления (иначе TDZ ломает раскрытие)', () => {
  const declare = app.indexOf('const pageNow = Number(options.page)');
  assert.ok(declare > 0, 'не найдено объявление pageNow');
  const uses = [...app.matchAll(/pageNow/g)].map((m) => m.index);
  const beforeDeclare = uses.filter((at) => at < declare);
  assert.equal(beforeDeclare.length, 0,
    'pageNow используется до объявления: ' + beforeDeclare.map((at) => app.slice(at - 60, at + 20).replace(/\s+/g, ' ')).join(' | '));
});

test('базовая отметка ставится после объявления pageNow', () => {
  const base = app.indexOf('Базовая отметка при первом заходе');
  const declare = app.indexOf('const pageNow = Number(options.page)');
  assert.ok(base > declare, 'блок базовой отметки стоит до объявления pageNow');
});
