// P3.2: подстановка путей в systemd-юнит экранируется, мёртвого кода нет.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const install = readFileSync(path.join(ROOT, 'deploy/install.sh'), 'utf8');
const vps = readFileSync(path.join(ROOT, 'deploy/install-vps.sh'), 'utf8');

test('P3.2: значения для sed экранируются в обоих установщиках', () => {
  for (const [name, text] of [['install.sh', install], ['install-vps.sh', vps]]) {
    assert.ok(text.includes("sed_repl() { printf '%s' \"$1\" | sed -e 's/[\\\\&|]/\\\\&/g'; }"),
      'нет функции экранирования в ' + name);
    assert.ok(text.includes('$(sed_repl "$APP_DIR")'), 'APP_DIR не экранируется в ' + name);
    assert.ok(text.includes('$(sed_repl "$DATA_DIR")'), 'DATA_DIR не экранируется в ' + name);
    assert.ok(text.includes('$(sed_repl "$NODE_BIN")'), 'NODE_BIN не экранируется в ' + name);
  }
});

test('P3.2: подстановка идёт через экранирование, а не напрямую', () => {
  for (const [name, text] of [['install.sh', install], ['install-vps.sh', vps]]) {
    assert.ok(!text.includes('"s|__APP_DIR__|$APP_DIR|g"'), 'осталась прямая подстановка пути в ' + name);
  }
});

test('P3.2: мёртвое присваивание ADMIN_PASS убрано', () => {
  assert.ok(!install.includes('ADMIN_PASS="${ADMIN_PASS:-}"'), 'осталась строка, которая присваивает переменную сама себе');
  // Зато генерация пароля и его запись в конфиг на месте.
  assert.ok(install.includes('ADMIN_PASS="$(head -c 18 /dev/urandom'), 'пароль не генерируется');
  assert.ok(install.includes('ADMIN_PASS=$ADMIN_PASS'), 'пароль не пишется в конфиг');
});
