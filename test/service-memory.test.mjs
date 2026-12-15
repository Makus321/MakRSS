// Память службы: 15.12 процесс упал с «Reached heap limit» на куче ~500 МБ
// (V8 берёт половину от MemoryMax). Лимит поднят, куча задана явно.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const unit = readFileSync(path.join(ROOT, 'deploy/rss-reader.service'), 'utf8');

const megabytes = (value) => {
  const m = /^(\d+)([MG])$/.exec(String(value ?? '').trim());
  if (!m) return 0;
  return Number(m[1]) * (m[2] === 'G' ? 1024 : 1);
};

test('службе выделено больше гигабайта', () => {
  const max = /^MemoryMax=(\S+)/m.exec(unit)?.[1] ?? '';
  assert.ok(megabytes(max) >= 1536, 'MemoryMax всё ещё ' + (max || 'не задан'));
});

test('куча Node задана явно и больше прежних ~500 МБ', () => {
  const opts = /^Environment=NODE_OPTIONS=(.*)$/m.exec(unit)?.[1] ?? '';
  const size = /--max-old-space-size=(\d+)/.exec(opts)?.[1] ?? '';
  assert.ok(Number(size) >= 1024, 'нет --max-old-space-size или он мал: ' + (size || 'нет'));
});

test('лимит службы оставляет место для нативной памяти', () => {
  const max = /^MemoryMax=(\S+)/m.exec(unit)?.[1] ?? '';
  const opts = /^Environment=NODE_OPTIONS=(.*)$/m.exec(unit)?.[1] ?? '';
  const size = Number(/--max-old-space-size=(\d+)/.exec(opts)?.[1] ?? 0);
  assert.ok(megabytes(max) - size >= 256, 'куча не помещается в MemoryMax с запасом');
});
