// P3.10: исторические документы лежат в docs/archive и не попадают в зеркало.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const publish = readFileSync(path.join(ROOT, 'tools/publish.ps1'), 'utf8');

const ARCHIVED = [
  'TODO-2026-12-01.md',
  'TODO.md',
  'TODO_231126.md',
  'TODO_2026-11-24.md',
  'TODO-css-2026-11-25.md',
  'TODO-plan-2026-11-24.md',
  'TODO-verified-2026-11-23.md',
  'PLAN-2026-11-27.md',
  'CSS_AUDIT_REPORT.md',
  'RENDER-AUDIT-2026-11-27.md',
];

test('P3.10: исторические документы перенесены в docs/archive', () => {
  for (const name of ARCHIVED) {
    assert.ok(existsSync(path.join(ROOT, 'docs/archive', name)), 'нет в архиве: ' + name);
    assert.ok(!existsSync(path.join(ROOT, name)), 'остался в корне: ' + name);
  }
});

test('P3.10: актуальные документы остались в корне', () => {
  for (const name of ['TODO-2026-12-02.md', 'AUDIT-2026-12-01-verified.md', 'README.md']) {
    assert.ok(existsSync(path.join(ROOT, name)), 'пропал из корня: ' + name);
  }
});

test('P3.10: в архиве есть пояснение, что это за файлы', () => {
  const note = readFileSync(path.join(ROOT, 'docs/archive/README.md'), 'utf8');
  assert.match(note, /Архив документов/);
  assert.match(note, /TODO-2026-12-02\.md/, 'нет ссылки на актуальный список');
});

test('P3.10: архив исключён из публикации', () => {
  const line = publish.split('\n').find((row) => row.includes('$excludeDirs')) ?? '';
  assert.ok(line.includes('docs\\archive'), 'каталог архива не исключён: ' + line.trim());
});
