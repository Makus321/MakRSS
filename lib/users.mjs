// Пользователи читалки: список логинов, роли, хеши паролей и ключи Fever.
// Данные лежат в <data>/users.json — отдельно от лент, у каждого пользователя
// своя папка <data>/u/<id>/ со своими подписками, статьями и медиа.

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { feverApiKey, hashPassword, newSecret, safeEqual, verifyPassword } from './auth.mjs';

const LOGIN_RE = /^[A-Za-z0-9._-]{3,32}$/;
const MIN_PASSWORD = 4;

export class Users {
  constructor(dataDir, log = () => {}) {
    this.dir = dataDir;
    this.file = path.join(dataDir, 'users.json');
    this.log = log;
    this.state = { version: 1, secret: '', users: [] };
    // Записи выстраиваем в очередь: раньше два параллельных save() писали в один
    // и тот же временный файл, переименовывали его друг у друга, и часть изменений
    // (новый пароль, удалённый пользователь) терялась.
    this.saveQueue = Promise.resolve();
    this.saveSeq = 0;
  }

  async init() {
    await mkdir(this.dir, { recursive: true });
    if (existsSync(this.file)) {
      // Ошибка чтения не должна приводить к «пустому списку»: следующая запись
      // затёрла бы users.json со всеми логинами. Пробуем несколько раз, а в
      // крайнем случае сохраняем копию файла.
      let parsed = null;
      for (let attempt = 0; attempt < 3 && !parsed; attempt += 1) {
        try {
          parsed = JSON.parse(await readFile(this.file, 'utf8'));
        } catch (err) {
          if (attempt === 2) {
            const backup = `${this.file}.broken-${Date.now()}`;
            const moved = await rename(this.file, backup).then(() => true, () => false);
            this.log(moved
              ? `users.json не прочитан (${err.message}); копия сохранена в ${path.basename(backup)}`
              : `users.json не прочитан (${err.message}); копию сохранить не удалось`);
          } else {
            await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
          }
        }
      }
      if (parsed) {
        this.state = { version: 1, secret: parsed.secret || '', users: Array.isArray(parsed.users) ? parsed.users : [] };
      } else {
        // Файл есть, но не читается. Продолжать нельзя: следующая запись затрёт
        // users.json, и все логины с паролями пропадут. Лучше остановить запуск
        // с понятной ошибкой — копия файла уже сохранена рядом.
        throw new Error('users.json не читается — запуск остановлен, чтобы не затереть логины');
      }
    }
    if (!this.state.secret) {
      this.state.secret = newSecret();
      await this.save();
    }
    return this;
  }

  // ------------------------------------------------------------- хранилище

  /**
   * Применяет правку и сохраняет. Если запись не удалась, состояние памяти
   * откатывается: иначе в памяти новый пароль, а на диске старый, и после
   * перезапуска человек не может войти.
   */
  async #commit(user, apply, snapshot) {
    const before = user ? { ...user } : null;
    const list = snapshot ?? null;
    try {
      const result = apply();
      await this.save();
      return result;
    } catch (err) {
      if (before) {
        for (const key of Object.keys(user)) delete user[key];
        Object.assign(user, before);
      }
      if (list) this.state.users = list;
      throw err;
    }
  }

  save() {
    // Одна повторная попытка: файл бывает занят синхронизацией или антивирусом.
    // Без неё память и диск расходились: в памяти пароль новый, на диске старый.
    const run = this.saveQueue
      .then(() => this.#writeNow())
      .catch(async (err) => {
        this.log(`users.json: повтор записи после ошибки (${err.message})`);
        await new Promise((resolve) => setTimeout(resolve, 150));
        return this.#writeNow();
      });
    // Очередь переживает ошибку: следующая запись всё равно выполнится.
    // Вызывающий получает отказ, чтобы не считать правку сохранённой.
    this.saveQueue = run.catch((err) => { this.log(`users.json не записан: ${err.message}`); });
    return run;
  }

  async #writeNow() {
    const text = JSON.stringify(this.state, null, 2);
    await mkdir(path.dirname(this.file), { recursive: true });
    // Имя временного файла уникально для каждой записи: параллельные сохранения
    // больше не мешают друг другу.
    const tmp = `${this.file}.${process.pid}.${(this.saveSeq += 1)}.tmp`;
    await writeFile(tmp, text, 'utf8');
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await rename(tmp, this.file);
        return;
      } catch (err) {
        if (attempt === 4) {
          // ownCloud и антивирус иногда держат файл. Перезаписывать users.json
          // напрямую нельзя: при сбое останется обрезанный JSON со всеми логинами.
          await rm(tmp, { force: true }).catch(() => {});
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, 120 * (attempt + 1)));
      }
    }
  }

  // ------------------------------------------------------------- выборки

  get all() { return this.state.users; }

  byId(id) { return this.state.users.find((u) => u.id === id) ?? null; }

  byLogin(login) {
    const needle = String(login ?? '').trim().toLowerCase();
    return this.state.users.find((u) => u.login.toLowerCase() === needle) ?? null;
  }

  byApiKey(key) {
    const needle = String(key ?? '').trim();
    if (!needle) return null;
    // Сравнение через safeEqual: обычное === позволяет подбирать ключ по времени ответа.
    return this.state.users.find((u) => u.apiKey && safeEqual(u.apiKey, needle) && !u.disabled) ?? null;
  }

  verify(user, password) {
    return Boolean(user) && !user.disabled && verifyPassword(password, user.hash);
  }

  /** Публичное представление пользователя (без хеша пароля). */
  view(user, extra = {}) {
    return {
      id: user.id,
      login: user.login,
      role: user.role,
      apiKey: user.apiKey,
      disabled: Boolean(user.disabled),
      createdAt: user.createdAt,
      lastSeenAt: user.lastSeenAt ?? null,
      ...extra,
    };
  }

  // ------------------------------------------------------------- изменения

  static validateLogin(login) {
    const value = String(login ?? '').trim();
    if (!LOGIN_RE.test(value)) return 'логин: 3–32 символа, латиница, цифры, точка, дефис или подчёркивание';
    return null;
  }

  static validatePassword(password) {
    if (String(password ?? '').length < MIN_PASSWORD) return `пароль короче ${MIN_PASSWORD} символов`;
    return null;
  }

  async create({ login, password, role = 'user' }) {
    const cleanLogin = String(login ?? '').trim();
    const loginError = Users.validateLogin(cleanLogin);
    if (loginError) throw new Error(loginError);
    const passwordError = Users.validatePassword(password);
    if (passwordError) throw new Error(passwordError);
    if (this.byLogin(cleanLogin)) throw new Error(`логин «${cleanLogin}» уже занят`);
    const user = {
      id: randomBytes(6).toString('hex'),
      login: cleanLogin,
      role: role === 'admin' ? 'admin' : 'user',
      hash: hashPassword(password),
      apiKey: feverApiKey(cleanLogin, password),
      sessionVersion: 0,
      createdAt: new Date().toISOString(),
      lastSeenAt: null,
      disabled: false,
    };
    return this.#commit(null, () => {
      this.state.users.push(user);
      return user;
    }, [...this.state.users]);
  }

  async setPassword(user, password) {
    const passwordError = Users.validatePassword(password);
    if (passwordError) throw new Error(passwordError);
    // Все выданные сессии становятся недействительными: смена пароля должна
    // выкидывать чужие устройства, иначе сообщение «сессии сброшены» — обман.
    return this.#commit(user, () => {
      user.hash = hashPassword(password);
      user.apiKey = feverApiKey(user.login, password);
      user.sessionVersion = (Number(user.sessionVersion) || 0) + 1;
      return user;
    });
  }

  async setRole(user, role) {
    return this.#commit(user, () => {
      user.role = role === 'admin' ? 'admin' : 'user';
      return user;
    });
  }

  async setDisabled(user, disabled) {
    return this.#commit(user, () => {
      user.disabled = Boolean(disabled);
      // Блокировка тоже отзывает сессии: иначе заблокированный остался бы в системе
      // до истечения cookie (до 30 дней).
      if (user.disabled) user.sessionVersion = (Number(user.sessionVersion) || 0) + 1;
      return user;
    });
  }

  /** Новый ключ Fever без смены пароля. */
  async renewApiKey(user) {
    return this.#commit(user, () => {
      user.apiKey = randomBytes(16).toString('hex');
      return user;
    });
  }

  async rename(user, login) {
    const cleanLogin = String(login ?? '').trim();
    const loginError = Users.validateLogin(cleanLogin);
    if (loginError) throw new Error(loginError);
    const other = this.byLogin(cleanLogin);
    if (other && other.id !== user.id) throw new Error(`логин «${cleanLogin}» уже занят`);
    // Сессия хранит логин: после переименования старые cookie всё равно не найдут
    // пользователя, но версию увеличиваем для единообразия с паролем и блокировкой.
    //
    // Ключ Fever (md5 от «логин:пароль») здесь НЕ пересчитываем: пароль хранится
    // только хешем, вычислить новый ключ не из чего. Оставленный ключ продолжает
    // работать — клиенты Fever используют его как строку, а не считают заново.
    // Как только пароль сменится, setPassword посчитает ключ уже от нового логина.
    return this.#commit(user, () => {
      user.login = cleanLogin;
      user.sessionVersion = (Number(user.sessionVersion) || 0) + 1;
      return user;
    });
  }

  async remove(user) {
    const list = [...this.state.users];
    await this.#commit(null, () => {
      const index = this.state.users.findIndex((u) => u.id === user.id);
      if (index >= 0) this.state.users.splice(index, 1);
    }, list);
  }

  countAdmins() {
    return this.state.users.filter((u) => u.role === 'admin' && !u.disabled).length;
  }

  /** Отметка «заходил» — сохраняем не чаще раза в 5 минут. */
  async touch(user) {
    const now = Date.now();
    if (user.lastSeenAt && now - Date.parse(user.lastSeenAt) < 5 * 60_000) return;
    user.lastSeenAt = new Date(now).toISOString();
    await this.save();
  }
}

/** Первый запуск: заводим администратора, иначе войти будет некому. */
export async function ensureDefaultAdmin(users, { login, password, log = () => {} }) {
  if (users.all.length) return null;
  const user = await users.create({ login, password, role: 'admin' });
  // Пароль в журнал НЕ пишем: он остаётся в логах навсегда. Показываем только
  // подсказку, если администратор создан со стандартным паролем.
  const hint = password === 'admin' ? ' (пароль по умолчанию — смените его в /admin)' : ' (пароль задан при установке)';
  log(`создан администратор «${user.login}»${hint}`);
  return user;
}

export const userDir = (dataDir, userId) => path.join(dataDir, 'u', userId);
