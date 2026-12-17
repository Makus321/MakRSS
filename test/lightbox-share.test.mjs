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
  assert.equal(imageFileName('Заголовок статьи', 'image/png'), 'zagolovok-stati.png');
  // Кириллица переводится в латиницу: часть получателей такие имена не принимает.
  assert.equal(imageFileName('Щука', 'image/jpeg'), 'shchuka.jpg');
  assert.equal(imageFileName('a b/c', 'image/jpeg'), 'a-b-c.jpg');
  assert.equal(imageFileName('', 'image/webp'), 'image.webp');
  assert.equal(imageFileName('снимок', 'application/octet-stream'), 'snimok.jpg');
  assert.equal(imageFileName('x', 'image/svg+xml'), 'x.svg');
  // Очень длинный заголовок не превращается в километровое имя.
  assert.ok(imageFileName('я'.repeat(200), 'image/png').length <= 66);
});

test('расширение файла берётся и из адреса картинки', () => {
  assert.equal(imageFileName('Т', 'application/octet-stream', 'https://cdn/a/pic.jfif'), 't.jpg');
  assert.equal(imageFileName('Т', '', 'https://cdn/a/pic.webp?v=1'), 't.webp');
  assert.equal(imageFileName('Т', 'image/x-icon'), 't.ico');
});

test('поделиться отдаёт файл, а не адрес прокси', () => {
  assert.ok(share.includes('new File([blob], name'), 'файл не создаётся');
  assert.ok(share.includes('navigator.share({ files: [file], title })'), 'файл не передаётся в лист «Поделиться»');
  assert.ok(!/navigator\.share\(\{\s*title,\s*url:/.test(share), 'снова отправляется ссылка');
  // Имя считается при подготовке файла и при докачке в момент нажатия.
  assert.ok(app.includes('imageFileName(data.title, blob.type, data.src)'), 'имя файла не из заголовка (подготовка)');
  assert.ok(share.includes('imageFileName(data.title || title, type, src)'), 'имя файла не из заголовка (докачка)');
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


test('файл уходит с типом картинки, иначе Android покажет «Поделиться текстом»', () => {
  assert.ok(app.includes('function safeImageMime('), 'тип файла не нормализуется');
  assert.ok(share.includes('safeImageMime(type, name)'), 'File создаётся с сырым типом');
  assert.ok(share.includes("if (!/^image\\//i.test(file.type)) throw"), 'нет страховки от текстового листа');
  assert.ok(share.includes('navigator.share({ files: [file], title })'), 'лист вызывается не с файлами');
  assert.ok(share.includes('if (canShare)'), 'нет проверки поддержки файлов');
});

test('картинка готовится заранее, при открытии просмотра', () => {
  assert.ok(app.includes('prepareLightboxFile().catch'), 'файл не готовится заранее');
  assert.ok(app.includes('data.blob = blob'), 'готовый файл не сохраняется');
  assert.ok(share.includes('let blob = data.blob'), 'поделиться не использует готовый файл');
});

test('сбой листа не оставляет человека без картинки', () => {
  assert.ok(share.includes("toast('Поделиться не вышло — картинка сохранена')"), 'нет сохранения при сбое');
  assert.ok(share.includes("if (shareErr?.name === 'AbortError') return;"), 'отмена листа считается ошибкой');
});


test('кнопка не остаётся выключенной после первой отправки', () => {
  assert.ok(app.includes("pointerdown', () => {"), 'касание не снимает блокировку');
  assert.ok(app.includes('if (shareBtn?.disabled) shareBtn.disabled = false;'), 'нет снятия блокировки');
  assert.ok(app.includes('if (shareBtn) shareBtn.disabled = false;'), 'кнопка не сбрасывается при открытии/закрытии');
  assert.ok(share.includes('20_000'), 'нет страховки по таймауту');
  assert.ok(share.includes("document.addEventListener('visibilitychange', unlock"), 'нет разблокировки при возврате в приложение');
});

test('шаги «Поделиться» уходят в журнал сервера — диагностика с телефона', () => {
  assert.ok(share.includes("fetch('/api/client-log'"), 'клиент не отправляет шаги на сервер');
  assert.ok(share.includes('build=${BUILD}'), 'в строке нет номера сборки');
  assert.ok(share.includes('trace.join('), 'шаги не попадают в строку');
  const core = readFileSync(path.join(ROOT, 'reader-core.mjs'), 'utf8');
  assert.ok(core.includes("route === 'POST /api/client-log'"), 'нет маршрута /api/client-log');
  assert.ok(core.includes('log(`клиент: ${text}`)'), 'строка не пишется в журнал');
});
