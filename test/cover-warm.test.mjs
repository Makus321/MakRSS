// Картинки: тип по байтам (jfif), заглушка не пропадает, прогрев обложек.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const core = readFileSync(path.join(ROOT, 'reader-core.mjs'), 'utf8');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const readability = readFileSync(path.join(ROOT, 'lib/readability.mjs'), 'utf8');

test('картинки принимаются по первым байтам, а не только по content-type', () => {
  // Habr отдаёт .jfif как application/octet-stream: раньше такая картинка отбрасывалась.
  const thumb = core.slice(core.indexOf('async function serveThumb'), core.indexOf('async function serveImage'));
  assert.ok(thumb.includes('sniffImageType(buffer)'), 'миниатюра не проверяет байты');
  // serveImage идёт ПОСЛЕ serveThumb — берём окно от него до следующей функции.
  const imageStart = core.indexOf('async function serveImage');
  const image = core.slice(imageStart, core.indexOf('async function serveVideo', imageStart) > 0
    ? core.indexOf('async function serveVideo', imageStart)
    : imageStart + 4000);
  assert.ok(image.includes('sniffImageType(buffer)'), 'полная картинка не проверяет байты');
  assert.ok(core.includes("'.jfif': 'image/jpeg'"), 'jfif не в списке типов');
});

test('заглушка-буква возвращается после повторных неудач', () => {
  const start = app.indexOf("document.addEventListener('error'");
  // Окно до конца обработчика: он подрос (сначала запасная буква, потом её адрес).
  const handler = app.slice(start, app.indexOf('requestCommentCounts();', start));
  assert.ok(handler.includes('useLetterThumb'), 'нет общего помощника заглушки');
  assert.ok(app.includes("img.getAttribute('src') !== img.dataset.letterSrc"), 'повторная ошибка оставляет пустую карточку');
});

test('прогрев обложек не берёт Telegram и аватары', () => {
  const fn = core.slice(core.indexOf('function scheduleCoverWarm'), core.indexOf('async function pumpCoverWarm'));
  assert.ok(fn.includes('startsWith(\'telegram\')'), 'Telegram не исключён');
  const pump = core.slice(core.indexOf('async function pumpCoverWarm'), core.indexOf('// ------------------------------------------------- докачка полного текста'));
  assert.ok(pump.includes('avatar'), 'аватары не отсеиваются');
  assert.ok(pump.includes('pageCover('), 'лёгкое извлечение обложки не используется');
});

test('обложка извлекается без полного разбора статьи', () => {
  assert.ok(readability.includes('export function pageCover'), 'нет экспорта pageCover');
  const fn = readability.slice(readability.indexOf('export function pageCover'), readability.indexOf('export function pageCover') + 300);
  assert.ok(fn.includes('og:image'), 'og:image не используется');
});
