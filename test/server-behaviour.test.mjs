// P3.9: поведенческие тесты контроллера — server.mjs запускается отдельным
// процессом на свободном порту и проверяется по HTTP: статика, вход, отказы.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOGIN = 'testadmin';
const PASSWORD = 'test-password-123';

/** Свободный порт: слушаем 0, забираем номер, закрываем. */
async function freePort() {
  const server = createServer();
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

async function dropDir(dir) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try { await rm(dir, { recursive: true, force: true }); return; }
    catch { await new Promise((done) => setTimeout(done, 120)); }
  }
}

/** Поднимает server.mjs и ждёт, пока он начнёт отвечать. */
async function startServer(dir) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dir,
      ADMIN_USER: LOGIN,
      ADMIN_PASS: PASSWORD,
      NODE_ENV: 'test',
      FETCH_FULL: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  let log = '';
  child.stdout.on('data', (chunk) => { log += String(chunk); });
  child.stderr.on('data', (chunk) => { log += String(chunk); });

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('сервер завершился: ' + log.slice(-400));
    try {
      const res = await fetch(base + '/api/session');
      if (res.ok) return { child, base, log: () => log };
    } catch { /* ещё не слушает */ }
    await new Promise((done) => setTimeout(done, 150));
  }
  child.kill('SIGKILL');
  throw new Error('сервер не поднялся за 20 с: ' + log.slice(-400));
}

async function stopServer(child, dir) {
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((done) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); done(); }, 5000);
      child.once('exit', () => { clearTimeout(timer); done(); });
    });
  }
  await dropDir(dir);
}

test('P3.9: контроллер отдаёт интерфейс, вход и отказы', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-srv-'));
  let running = null;
  try {
    running = await startServer(dir);
    const { base } = running;

    const session = await fetch(base + '/api/session');
    assert.equal(session.status, 200, 'нет /api/session');
    const sessionJson = await session.json();
    assert.equal(sessionJson.authRequired, true, 'вход должен требоваться');

    const page = await fetch(base + '/');
    assert.equal(page.status, 200, 'главная не отдаётся');
    assert.match(await page.text(), /<html/i, 'главная без разметки');

    const script = await fetch(base + '/app.js');
    assert.equal(script.status, 200, 'нет app.js');
    assert.equal(script.headers.get('x-content-type-options'), 'nosniff', 'статика без nosniff');

    const unknown = await fetch(base + '/nope.js');
    assert.equal(unknown.status, 404, 'неизвестный адрес должен давать 404');

    const anon = await fetch(base + '/api/data');
    assert.equal(anon.status, 401, 'без входа /api/data должен отдавать 401');

    const badLogin = await fetch(base + '/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login: LOGIN, password: 'неверный' }),
    });
    assert.equal(badLogin.status, 401, 'неверный пароль должен давать 401');

    const login = await fetch(base + '/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login: LOGIN, password: PASSWORD, remember: true }),
    });
    assert.equal(login.status, 200, 'вход не принят: ' + (await login.text()).slice(0, 200));
    const cookie = (login.headers.getSetCookie?.() ?? []).map((row) => row.split(';')[0]).join('; ');
    assert.match(cookie, /rss_session=/, 'вход не выдал cookie');

    const data = await fetch(base + '/api/data', { headers: { cookie } });
    assert.equal(data.status, 200, 'с входом /api/data не отвечает');
    const payload = await data.json();
    assert.ok(Array.isArray(payload.feeds), 'в ответе нет списка лент');
  } finally {
    if (running) await stopServer(running.child, dir);
    else await dropDir(dir);
  }
});

test('P3.9: чужой Origin на POST отклоняется (CSRF)', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rss-srv-'));
  let running = null;
  try {
    running = await startServer(dir);
    const res = await fetch(running.base + '/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ login: LOGIN, password: PASSWORD }),
    });
    assert.equal(res.status, 403, 'запрос с чужого сайта должен отклоняться');
  } finally {
    if (running) await stopServer(running.child, dir);
    else await dropDir(dir);
  }
});
