// P1.1: адрес клиента из X-Forwarded-For — справа налево, левые значения подделываются.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clientIpFrom } from '../lib/client-ip.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const trusted = new Set(['127.0.0.1', '::1']);
const isTrusted = (address) => trusted.has(address);

test('P1.1: подставленный клиентом адрес не считается клиентским', () => {
  // Клиент прислал «1.2.3.4», nginx дописал настоящий — берём правый.
  assert.equal(clientIpFrom('127.0.0.1', '1.2.3.4, 5.6.7.8', isTrusted), '5.6.7.8');
  // Клиент прислал сразу пачку — всё равно берём последний (его добавил прокси).
  assert.equal(clientIpFrom('127.0.0.1', '9.9.9.9, 8.8.8.8, 5.6.7.8', isTrusted), '5.6.7.8');
});

test('P1.1: без доверенного прокси заголовку не верим', () => {
  assert.equal(clientIpFrom('203.0.113.9', '1.2.3.4', isTrusted), '203.0.113.9');
});

test('P1.1: цепочка из доверенных адресов даёт ближайший к нам', () => {
  assert.equal(clientIpFrom('127.0.0.1', '10.0.0.1, 127.0.0.1', (address) => address.startsWith('127.') || address.startsWith('10.')), '127.0.0.1');
});

test('P1.1: пустой заголовок — адрес сокета', () => {
  assert.equal(clientIpFrom('127.0.0.1', '', isTrusted), '127.0.0.1');
  assert.equal(clientIpFrom('127.0.0.1', undefined, isTrusted), '127.0.0.1');
});

test('P1.1: server.mjs использует общий разборщик', () => {
  const server = read('server.mjs');
  const start = server.indexOf('function clientIp(req) {');
  assert.ok(start > 0, 'нет функции clientIp');
  const body = server.slice(start, start + 300);
  assert.ok(body.includes('clientIpFrom('), 'нет вызова clientIpFrom');
  assert.ok(!body.includes("split(',')"), 'вернулся собственный разбор заголовка');
});