// P1.2 и P1.3: лимит на Basic Auth и убранная legacy-авторизация в ядре.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

test('P1.2: Basic Auth учитывает лимит входа и предел одновременных проверок', () => {
  const server = read('server.mjs');
  const start = server.indexOf('const basic = parseBasicAuth(');
  const block = server.slice(start, start + 1200);
  assert.ok(block.includes('loginBlocked(ip)'), 'Basic не проверяет лимит входа');
  assert.ok(block.includes('loginFailed(ip)'), 'неудачная попытка Basic не считается');
  assert.ok(block.includes('basicChecksInFlight'), 'нет предела одновременных проверок scrypt');
});

test('P1.3: ключ Fever в адресной строке не открывает /api/*', () => {
  const core = read('reader-core.mjs');
  const start = core.indexOf('function isAuthenticated(req, url)');
  // Окно ограничено самим объявлением: следующая функция может быть любой.
  const next = core.indexOf('\nfunction ', start + 10);
  const body = core.slice(start, next > start ? next : start + 2000);
  assert.ok(!body.includes('checkApiKey'), 'api_key снова принимается в isAuthenticated');
});

test('P1.3: legacy-маршрут смены логина и пароля удалён из ядра', () => {
  const core = read('reader-core.mjs');
  assert.ok(!core.includes("route === 'POST /api/settings/credentials'"), 'маршрут credentials вернулся в ядро');
});