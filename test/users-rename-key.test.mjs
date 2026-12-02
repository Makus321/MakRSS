// P2.10: переименование логина и ключ Fever.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Users } from '../lib/users.mjs';
import { feverApiKey } from '../lib/auth.mjs';

async function makeUsers() {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-rename-'));
  const users = new Users(dir, () => {});
  await users.init();
  return { dir, users };
}

test('P2.10: после переименования ключ Fever продолжает работать', async () => {
  const { dir, users } = await makeUsers();
  try {
    const user = await users.create({ login: 'old', password: '<PASSWORD_5>' });
    const keyBefore = user.apiKey;
    await users.rename(user, 'new');
    assert.equal(user.login, 'new');
    // Ключ не пересчитан — но он по-прежнему находит пользователя.
    assert.equal(user.apiKey, keyBefore, 'ключ изменился без смены пароля');
    assert.equal(users.byApiKey(keyBefore)?.id, user.id, 'старый ключ перестал работать');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('P2.10: смена пароля после переименования считает ключ от нового логина', async () => {
  const { dir, users } = await makeUsers();
  try {
    const user = await users.create({ login: 'old', password: '<PASSWORD_5>' });
    await users.rename(user, 'new');
    await users.setPassword(user, '<PASSWORD_6>');
    assert.equal(user.apiKey, feverApiKey('new', '<PASSWORD_6>'), 'ключ посчитан от старого логина');
    assert.equal(users.byApiKey(user.apiKey)?.id, user.id);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});