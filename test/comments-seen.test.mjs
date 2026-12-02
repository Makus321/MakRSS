// Отметка «прочитано» в комментариях ставится только по реально видимым узлам.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

const progress = (() => {
  const start = app.indexOf('function trackCommentsProgress()');
  assert.ok(start > 0, 'не найдена trackCommentsProgress');
  return app.slice(start, app.indexOf('\n}', start));
})();

test('скрытые и неразложенные комментарии не считаются видимыми', () => {
  // Нулевой прямоугольник у скрытого узла раньше проходил проверку «видим»,
  // и отметка прочитанного прыгала на максимальный id — все дочерние ветки
  // становились прочитанными сразу.
  assert.ok(progress.includes('rect.height < 8'), 'нет проверки высоты');
  assert.ok(progress.includes('rect.width < 8'), 'нет проверки ширины');
});

test('границы экрана проверяются строго', () => {
  assert.ok(progress.includes('rect.bottom <= 0'), 'нижняя граница не проверяется');
  assert.ok(progress.includes('rect.top >= window.innerHeight'), 'верхняя граница не проверяется');
  assert.ok(!progress.includes('rect.bottom < 0 || rect.top > window.innerHeight'),
    'осталась прежняя проверка без учёта нулевых прямоугольников');
});

test('отметка двигается только вперёд и не отмечает блок вне экрана', () => {
  assert.ok(progress.includes('if (!visibleMax || visibleMax <= seen) continue;'), 'отметка может откатиться назад');
  assert.ok(progress.includes('if (!block.getBoundingClientRect().height) continue;'), 'нет проверки блока целиком');
});