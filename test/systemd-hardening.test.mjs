// P3.1: ограничения systemd для службы.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const unit = readFileSync(path.join(ROOT, 'deploy/rss-reader.service'), 'utf8');

const has = (line) => assert.ok(unit.split('\n').some((row) => row.trim() === line), 'нет строки: ' + line);

test('P3.1: базовые ограничения на месте', () => {
  for (const line of [
    'NoNewPrivileges=yes', 'PrivateTmp=yes', 'ProtectSystem=strict', 'ProtectHome=yes',
    'ProtectKernelTunables=yes', 'ProtectControlGroups=yes', 'RestrictSUIDSGID=yes',
    'RestrictNamespaces=yes', 'LockPersonality=yes', 'RestrictRealtime=yes',
  ]) has(line);
});

test('P3.1: добавлены устройства, часы, имя узла, журнал ядра', () => {
  for (const line of ['PrivateDevices=yes', 'ProtectClock=yes', 'ProtectHostname=yes', 'ProtectKernelLogs=yes']) has(line);
});

test('P3.1: права root не нужны', () => {
  has('CapabilityBoundingSet=');
  has('AmbientCapabilities=');
});

test('P3.1: сетевые семейства ограничены разумно', () => {
  has('RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK');
  // AF_UNIX обязателен для Node, AF_NETLINK — для резолвера; без них служба не работает.
  const line = unit.split('\n').find((row) => row.startsWith('RestrictAddressFamilies=')) ?? '';
  for (const family of ['AF_UNIX', 'AF_INET', 'AF_NETLINK']) {
    assert.ok(line.includes(family), 'нет семейства: ' + family);
  }
});

test('P3.1: маска прав и лимит перезапусков', () => {
  has('UMask=0027');
  has('StartLimitIntervalSec=120');
  has('StartLimitBurst=5');
  // Лимиты перезапуска относятся к секции [Unit] — проверяем порядок секций.
  const serviceAt = unit.indexOf('[Service]');
  assert.ok(unit.indexOf('StartLimitBurst') < serviceAt, 'лимит перезапуска попал в [Service]');
});

test('P3.1: каталог данных остаётся единственным на запись', () => {
  const line = unit.split('\n').find((row) => row.startsWith('ReadWritePaths=')) ?? '';
  assert.equal(line, 'ReadWritePaths=__DATA_DIR__');
});
