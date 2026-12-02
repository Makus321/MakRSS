// P2.11: повтор по https только для сетевых сбоев; тип ошибки сохраняется.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const core = readFileSync(path.join(ROOT, 'reader-core.mjs'), 'utf8');
const fn = (() => {
  const start = core.indexOf('async function httpGet(url, opts = {})');
  assert.ok(start > 0, 'не найдена httpGet');
  return core.slice(start, core.indexOf('\n}', start) + 2);
})();

test('P2.11: приватный адрес не повторяется по https', () => {
  assert.ok(fn.includes("err?.code === 'SSRF'"), 'нет проверки кода SSRF');
  assert.ok(fn.includes('err instanceof SsrfError'), 'нет проверки класса');
  const guard = fn.indexOf('SSRF');
  const retry = fn.indexOf("replace(/^http:\\/\\//i, 'https://')");
  assert.ok(guard < retry, 'проверка SSRF стоит после повтора');
});

test('P2.11: тип и причина ошибки не теряются', () => {
  assert.ok(fn.includes('wrapped.name = err2.name || err.name'), 'потеряно имя ошибки');
  assert.ok(fn.includes('wrapped.code = err2.code ?? err.code'), 'потерян код ошибки');
  assert.ok(fn.includes('wrapped.cause ='), 'потеряна причина');
  assert.ok(!/throw new Error\(err2\.cause\?\.message \?\? err2\.message \?\? err\.message\);/.test(fn),
    'остался прежний throw с потерей типа');
});

test('P2.11: для https-адреса повтора нет', () => {
  assert.ok(fn.includes("if (!/^http:\\/\\//i.test(url)) throw err;"), 'повтор выполняется и для https');
});