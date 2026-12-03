// P2.18: размер картинки по содержимому — PNG и JPEG.
import test from 'node:test';
import assert from 'node:assert/strict';
import { imageSize } from '../lib/imagesize.mjs';

/** PNG: сигнатура + IHDR с заданным именем блока и размерами. */
function png(width, height, chunk = 'IHDR') {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8);
  head.write(chunk, 12, 'ascii');
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.alloc(16)]);
}

/** JPEG: SOI + сегмент APP0 + SOF0 с размерами + хвост. */
function jpeg(width, height, { sos = false, padding = 0 } = {}) {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const soff = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
  const pad = Buffer.alloc(padding, 0xff);
  const parts = [Buffer.from([0xff, 0xd8]), app0, pad, soff, Buffer.from([0xff, 0xd9])];
  if (sos) parts.splice(3, 0, Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]));
  return Buffer.concat(parts);
}

test('P2.18: PNG читается только с блоком IHDR', () => {
  assert.deepEqual(imageSize(png(1200, 630)), { width: 1200, height: 630 });
  assert.equal(imageSize(png(1200, 630, 'IDAT')), null, 'размер взят из чужого блока');
});

test('P2.18: нулевые размеры PNG отбрасываются', () => {
  assert.equal(imageSize(png(0, 630)), null);
  assert.equal(imageSize(png(1200, 0)), null);
});

test('P2.18: JPEG с байтами-заполнителями FF FF перед маркером', () => {
  assert.deepEqual(imageSize(jpeg(800, 600, { padding: 4 })), { width: 800, height: 600 });
});

test('P2.18: после SOS размер не ищется', () => {
  // Внутри сжатых данных могут случайно встретиться байты, похожие на SOF.
  assert.equal(imageSize(jpeg(800, 600, { sos: true })), null);
});

test('P2.18: хватает ровно девяти байт на SOF', () => {
  const full = jpeg(1024, 768);
  const sofAt = full.indexOf(Buffer.from([0xff, 0xc0]));
  const exact = full.subarray(0, sofAt + 9);
  assert.deepEqual(imageSize(exact), { width: 1024, height: 768 });
});

test('P2.18: короткий буфер не роняет разбор', () => {
  assert.equal(imageSize(Buffer.alloc(0)), null);
  assert.equal(imageSize(Buffer.from([0xff, 0xd8, 0xff])), null);
  assert.equal(imageSize(null), null);
});