// Волна 2: Users — откат при неудачной записи (P1.9) и fail-closed (P1.10).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Users } from '../lib/users.mjs';

async function makeUsers() {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-users-'));
  const users = new Users(dir, () => {});
  await users.init();
  return { dir, users };
}

test('P1.9: неудачная запись не оставляет новый пароль в памяти', async () => {
  const { dir, users } = await makeUsers();
  try {
    const user = await users.create({ login: 'tester', password: 'pass1234' });
    const before = { hash: user.hash, apiKey: user.apiKey, sessionVersion: user.sessionVersion };
    // Ломаем запись: как будто диск занят.
    const original = users.save.bind(users);
    users.save = () => Promise.reject(new Error('диск занят'));
    await assert.rejects(() => users.setPassword(user, 'новыйпароль'), /диск занят/);
    users.save = original;
    assert.equal(user.hash, before.hash, 'хэш пароля изменился, хотя запись не прошла');
    assert.equal(user.apiKey, before.apiKey, 'ключ Fever изменился, хотя запись не прошла');
    assert.equal(user.sessionVersion, before.sessionVersion, 'версия сессии изменилась');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('P1.9: неудачное создание не оставляет пользователя в списке', async () => {
  const { dir, users } = await makeUsers();
  try {
    const original = users.save.bind(users);
    users.save = () => Promise.reject(new Error('диск занят'));
    await assert.rejects(() => users.create({ login: 'newbie', password: 'pass1234' }), /диск занят/);
    users.save = original;
    assert.equal(users.byLogin('newbie'), null, 'пользователь остался в памяти после отказа записи');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('P1.10: нечитаемый users.json останавливает запуск', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-users-'));
  try {
    await writeFile(path.join(dir, 'users.json'), '{ это не json', 'utf8');
    const logs = [];
    const users = new Users(dir, (line) => logs.push(line));
    await assert.rejects(() => users.init(), /users\.json не читается/);
    // Копия битого файла должна остаться рядом для разбора.
    const names = (await import('node:fs')).readdirSync(dir);
    assert.ok(names.some((name) => name.startsWith('users.json.broken-')), 'нет копии битого файла');
    assert.ok(logs.some((line) => line.includes('users.json не прочитан')), 'нет записи в журнале');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});