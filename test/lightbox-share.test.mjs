// «Поделиться» в просмотре картинки: отдаём файл, а не ссылку на прокси.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageFileName } from '../public/format.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const share = app.slice(app.indexOf('async function shareLightboxImage'), app.indexOf('function closeLightbox'));

test('имя файла: из заголовка и типа картинки', () => {
  assert.equal(imageFileName('Заголовок статьи', 'image/png'), 'заголовок-статьи.png');
  assert.equal(imageFileName('a b/c', 'image/jpeg'), 'a-b-c.jpg');
  assert.equal(imageFileName('', 'image/webp'), 'image.webp');
  assert.equal(imageFileName('снимок', 'application/octet-stream'), 'снимок.jpg');
  assert.equal(imageFileName('x', 'image/svg+xml'), 'x.svg');
  // Очень длинный заголовок не превращается в километровое имя.
  assert.ok(imageFileName('я'.repeat(200), 'image/png').length <= 66);
});

test('расширение файла берётся и из адреса картинки', () => {
  assert.equal(imageFileName('Т', 'application/octet-stream', 'https://cdn/a/pic.jfif'), 'т.jpg');
  assert.equal(imageFileName('Т', '', 'https://cdn/a/pic.webp?v=1'), 'т.webp');
  assert.equal(imageFileName('Т', 'image/x-icon'), 'т.ico');
});

test('поделиться отдаёт файл, а не адрес прокси', () => {
  assert.ok(share.includes('new File([blob], name'), 'файл не создаётся');
  assert.ok(share.includes('navigator.share({ files: [file], title })'), 'файл не передаётся в лист «Поделиться»');
  assert.ok(!/navigator\.share\(\{\s*title,\s*url:/.test(share), 'снова отправляется ссылка');
  assert.ok(share.includes('imageFileName(data.title || title, blob.type, src)'), 'имя файла не из заголовка');
});

test('без поддержки файлов картинка сохраняется', () => {
  assert.ok(share.includes('saveImageBlob(blob, name)'), 'нет запасного сохранения');
  assert.ok(share.includes("toast('Картинка сохранена')"), 'нет сообщения о сохранении');
  assert.ok(app.includes('link.download = name'), 'ссылка сохранения не задаёт имя файла');
  assert.ok(app.includes('URL.revokeObjectURL(url)'), 'объектный адрес не освобождается');
});

test('картинка берётся из просмотра, а не из устаревшего состояния', () => {
  assert.ok(share.includes("$('#lightbox-img')?.currentSrc"), 'нет чтения текущего адреса');
  assert.ok(share.includes("credentials: 'include'"), 'картинка запрашивается без cookie');
  assert.ok(share.includes('if (!blob.size) throw new Error'), 'пустой ответ не проверяется');
});

test('исходный адрес картинки сохраняется для крайнего случая', () => {
  assert.ok(app.includes('parsed.searchParams.get(\'u\')'), 'не разбирается адрес прокси');
  assert.ok(app.includes('original,'), 'исходный адрес не сохраняется в состоянии');
  assert.ok(share.includes("navigator.clipboard.writeText(absolute)"), 'нет копии исходного адреса');
});

test('кнопка блокируется, пока идёт отправка', () => {
  assert.ok(share.includes('button.disabled = true'), 'кнопка не блокируется');
  assert.ok(share.includes('button.disabled = false'), 'кнопка не разблокируется');
});
