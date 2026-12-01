// P1.33 (гонки клиента) и P1.34 (установочные скрипты).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const app = read('public/app.js');
const vps = read('deploy/install-vps.sh');
const dev = read('deploy/install.sh');

test('P1.33: ответ загрузки не применяется после смены раздела', () => {
  const start = app.indexOf('async function fetchViewInner');
  const body = app.slice(start, start + 2000);
  assert.ok(body.includes('const mySeq = viewSeq;'), 'нет снимка номера вида');
  assert.ok(body.includes('if (mySeq !== viewSeq) return false;'), 'ответ не проверяется');
});

test('P1.33: у loadData есть счётчик запусков', () => {
  assert.ok(app.includes('let loadSeq = 0;'), 'нет счётчика loadData');
  assert.ok(app.includes('const myRun = (loadSeq += 1);'), 'счётчик не увеличивается');
  assert.ok(app.includes('if (myRun !== loadSeq) return;'), 'поздний ответ не отбрасывается');
});

test('P1.33: таймеры не опрашивают сервер без входа', () => {
  assert.ok(app.includes("if (state.session?.authenticated === false) return;"), 'нет проверки авторизации в опросе');
});

test('P1.33: ?reset=1 не запускает загрузку данных', () => {
  const start = app.indexOf('async function start()');
  const body = app.slice(start, start + 400);
  assert.ok(body.includes('if (resetRequested) return;'), 'страница сброса грузит данные');
});

test('P1.34: скрипты переведены в LF — иначе bash на Linux падает на возврате каретки', () => {
  for (const [name, text] of [['install-vps.sh', vps], ['install.sh', dev]]) {
    assert.ok(!text.includes('\r\n'), name + ': файл с CRLF');
  }
});

test('P1.34: домен, пользователь и порты проверяются', () => {
  assert.ok(vps.includes('недопустимый DOMAIN'), 'нет проверки домена');
  assert.ok(vps.includes('недопустимое имя APP_USER'), 'нет проверки имени пользователя');
  assert.ok(vps.includes('недопустимый порт'), 'нет проверки портов');
});

test('P1.34: архив Node.js сверяется по сумме во временном каталоге', () => {
  assert.ok(vps.includes('tmp="$(mktemp -d)"'), 'нет временного каталога');
  assert.ok(vps.includes("trap 'rm -rf \"$tmp\"' EXIT"), 'нет уборки каталога');
  assert.ok(vps.includes('SHASUMS256.txt'), 'нет файла контрольных сумм');
  assert.ok(vps.includes('sha256sum -c -'), 'нет сверки суммы');
  assert.ok(!vps.includes('curl -fsSL "$url" -o "/tmp/${tarball}"'), 'осталась загрузка в /tmp');
});

test('P1.34: env-файл с паролем пишется под umask 077', () => {
  assert.ok(vps.includes('umask 077'), 'install-vps.sh: нет umask');
  assert.ok(dev.includes('umask 077'), 'install.sh: нет umask');
  assert.ok(vps.includes('umask 022'), 'install-vps.sh: umask не возвращается');
  assert.ok(dev.includes('umask 022'), 'install.sh: umask не возвращается');
});