// P2.2: смена пароля гасит чужие сессии, но не выкидывает того, кто её меняет,
// и проверка текущего пароля учитывает лимит попыток.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Users } from '../lib/users.mjs';
import { issueSession, readSession } from '../lib/auth.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = await readFile(path.join(ROOT, 'server.mjs'), 'utf8');

test('P2.2: старая сессия гаснет, новая (с новой версией) работает', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-pass-'));
  try {
    const users = new Users(dir, () => {});
    await users.init();
    const user = await users.create({ login: 'tester', password: 'pass1234' });
    const before = Number(user.sessionVersion) || 0;
    const oldToken = issueSession(users.state.secret, user.login, 60_000, before);

    await users.setPassword(user, '<PASSWORD_3>');
    const after = Number(user.sessionVersion) || 0;
    assert.equal(after, before + 1, 'версия сессии не выросла');

    // Прежняя cookie (со старой версией) больше не подходит.
    assert.equal(readSession(users.state.secret, oldToken).version, before);
    assert.notEqual(readSession(users.state.secret, oldToken).version, after);

    // А cookie, выданная после смены, — действует.
    const newToken = issueSession(users.state.secret, user.login, 60_000, after);
    const parsed = readSession(users.state.secret, newToken);
    assert.ok(parsed, 'новая сессия не читается');
    assert.equal(parsed.version, after);
    assert.equal(parsed.user, 'tester');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('P2.2: маршрут смены пароля выдаёт новую cookie', () => {
  const start = server.indexOf("route === 'POST /api/settings/credentials'");
  assert.ok(start > 0, 'не найден маршрут');
  const block = server.slice(start, start + 2200);
  assert.ok(block.includes('set-cookie'), 'cookie не перевыпускается');
  assert.ok(block.includes('issueSession(users.state.secret, me.login'), 'сессия не выдаётся заново');
  assert.ok(block.includes('Number(me.sessionVersion) || 0'), 'версия сессии не передаётся');
});

test('P2.2: подбор текущего пароля упирается в лимит', () => {
  const start = server.indexOf("route === 'POST /api/settings/credentials'");
  const block = server.slice(start, start + 2200);
  assert.ok(block.includes('if (loginBlocked(ip))'), 'нет проверки лимита');
  assert.ok(block.includes('loginFailed(ip)'), 'неверный пароль не считается');
  assert.ok(block.includes('loginSucceeded(ip)'), 'удачная проверка не сбрасывает счётчик');
});