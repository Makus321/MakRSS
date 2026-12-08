// Офлайн: превью не должно оставаться пустым — заглушка-буква держится,
// даже если «картинка» пришла пустой (0×0 из кэша).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const sw = readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');

test('пустой кадр заменяется заглушкой, а фон не снимается', () => {
  const handler = app.slice(app.indexOf("document.addEventListener('load'"), app.indexOf("document.addEventListener('error'"));
  assert.ok(handler.includes('img.naturalWidth < 8'), 'нулевой кадр не распознаётся');
  assert.ok(handler.includes('useLetterThumb(img)'), 'заглушка не подставляется');
  // Фон-заглушка теперь не снимается никогда: прозрачная картинка оставляла
  // карточку пустой.
  assert.ok(!handler.includes("img.style.backgroundImage = ''"), 'фон всё ещё снимается');
});

test('есть страховка, если ни load, ни error не пришли', () => {
  const timer = app.slice(app.indexOf('Страховка на случай'), app.indexOf('Страховка на случай') + 500);
  assert.ok(timer.includes('setTimeout'), 'нет проверки по таймеру');
  assert.ok(timer.includes('useLetterThumb(img)'), 'таймер не ставит заглушку');
});

test('битым считается и «загрузившийся» пустой кадр', () => {
  const fn = app.slice(app.indexOf('function fallbackThumbs'), app.indexOf('function holdImageSpace'));
  assert.ok(fn.includes('img.naturalWidth < 8'), 'пустой кадр не считается битым');
  assert.ok(!fn.includes('img.naturalWidth === 0'), 'осталась проверка только на ноль');
});

test('воркер не кэширует пустые и не-картинки', () => {
  const fn = sw.slice(sw.indexOf('async function cacheFirst'), sw.indexOf('const MEDIA_LIMIT'));
  assert.ok(fn.includes("type.startsWith('image/')"), 'тип ответа не проверяется');
  assert.ok(fn.includes('length !== 0'), 'пустой ответ кэшируется');
  assert.ok(fn.includes('await cache.delete(request)'), 'пустое из кэша не выбрасывается');
  assert.ok(fn.includes("cachedType.startsWith('image/')"), 'кэш не проверяется на тип');
});
