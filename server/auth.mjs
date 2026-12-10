import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { email, permissions, reject, todayAt } from './validation.mjs';
import { demoGuest, demoOwner, demoStore, isDemoStore, publicDemoStore } from './demo-accounts.mjs';

const derive = promisify(scrypt);
const fakeHash = '0'.repeat(32) + ':' + '0'.repeat(64);
const sessionDays = 7;
const cookieName = 'storecore_session';
const returnCookie = 'storecore_demo_return';
const demoTTL = 3600;
const sessionTTL = sessionDays * 86400;
const digest = value => createHash('sha256').update(value).digest('hex');

export function validatePassword(value) {
  if (typeof value !== 'string' || [...value].length < 6 || [...value].length > 128) {
    reject(400, 'Use a password between 6 and 128 characters.');
  }
  return value;
}
export async function hashPassword(value) {
  const password = validatePassword(value);
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + (await derive(password, salt, 32)).toString('hex');
}
async function matchesPassword(password, hash) {
  const [salt, expected] = hash.split(':');
  const actual = await derive(password, salt, 32);
  return timingSafeEqual(actual, Buffer.from(expected, 'hex'));
}
function cookie(res, raw, secure, maxAge, name = cookieName) {
  res.cookie(name, raw, { httpOnly: true, secure, sameSite: 'strict', path: '/', maxAge });
}
export function presentSession(user, timeZone) {
  return {
    id: user.id, name: user.name, email: user.email, role: user.role, store_id: user.store_id,
    store_name: user.store_name, permissions: user.role === 'owner' ? permissions : JSON.parse(user.permissions),
    must_change: Boolean(user.must_change), today: todayAt(timeZone),
    receipt_paper: user.receipt_paper || 'a4', auto_print: Boolean(user.auto_print),
    demo_store: isDemoStore(user.store_id), demo_operator: user.id === demoOwner,
    subscription: user.role === 'owner' ? {
      status: user.store_status, expiry: user.expiry, due_cents: user.due_cents
    } : null,
    store_locked: user.role !== 'platform' && (user.store_status !== 'active' || user.expiry < todayAt(timeZone))
  };
}
const userJoin = 'SELECT u.*, s.name AS store_name, s.status AS store_status, s.expiry, s.due_cents, r.paper AS receipt_paper, r.auto_print FROM users u LEFT JOIN stores s ON s.id = u.store_id LEFT JOIN receipt_print_preferences r ON r.store_id = s.id';
function rawToken(req, name = cookieName) {
  const pointer = (req.get('cookie') || '').split(';').map(value => value.trim()).find(value => value.startsWith(name + '='));
  const token = pointer?.slice(name.length + 1);
  return /^[a-f0-9]{64}$/.test(token || '') ? token : null;
}
function tokenFrom(req) {
  const raw = rawToken(req);
  return raw ? digest(raw) : null;
}
const nowSeconds = () => Math.floor(Date.now() / 1000);
export function authFor(db, config) {
  const secure = config.NODE_ENV === 'production';
  const timeZone = config.STORE_TIME_ZONE || 'Asia/Karachi';
  const attempts = new Map();
  let loginRequests = 0;
  function limit(key, max) {
    const now = Date.now();
    if (++loginRequests % 100 === 0) {
      for (const [k, value] of attempts) if (value.until <= now) attempts.delete(k);
    }
    let item = attempts.get(key);
    if (!item || item.until <= now) {
      item = { count: 0, until: now + 15 * 60_000 };
      if (attempts.size > 10_000) attempts.delete(attempts.keys().next().value);
      attempts.set(key, item);
    }
    if (++item.count > max) reject(429, 'Too many sign-in attempts. Try again in 15 minutes.');
  }
  async function signIn(req, res) {
    limit('ip:' + req.ip, 30);
    const login = email(req.body.email);
    const password = validatePassword(req.body.password);
    limit('login:' + login, 12);
    const user = await db.one(userJoin + ' WHERE u.email = ?', [login]);
    const valid = await matchesPassword(password, user?.password_hash || fakeHash);
    if (!user || !valid || !user.enabled) reject(401, 'Email or password is incorrect.');
    attempts.delete('login:' + login);
    const raw = randomBytes(32).toString('hex');
    await db.transaction(async tx => {
      const current = await tx.one('SELECT password_hash, enabled FROM users WHERE id = ?' + tx.lock, [user.id]);
      if (!current?.enabled || current.password_hash !== user.password_hash) reject(401, 'Sign in again.');
      await tx.run('DELETE FROM sessions WHERE expires <= ?', [Math.floor(Date.now() / 1000)]);
      const prior = tokenFrom(req);
      if (prior) await tx.run('DELETE FROM sessions WHERE token_hash = ?', [prior]);
      await tx.run('INSERT INTO sessions VALUES (?, ?, ?)', [digest(raw), user.id, Math.floor(Date.now() / 1000) + sessionTTL]);
    });
    cookie(res, raw, secure, sessionTTL * 1000);
    if (rawToken(req, returnCookie)) cookie(res, '', secure, 0, returnCookie);
    res.json(presentSession(user, timeZone));
  }
  async function session(req, _res, next) {
    const token = tokenFrom(req);
    const user = token ? await db.one(userJoin + ' JOIN sessions t ON t.user_id = u.id WHERE t.token_hash = ? AND t.expires > ? AND u.enabled = 1',
      [token, Math.floor(Date.now() / 1000)]) : null;
    if (!user) reject(401, 'Sign in to continue.');
    req.user = presentSession(user, timeZone);
    req.tokenHash = token;
    next();
  }
  async function signOut(req, res) {
    const token = tokenFrom(req);
    if (token) await db.run('DELETE FROM sessions WHERE token_hash = ?', [token]);
    cookie(res, '', secure, 0);
    cookie(res, '', secure, 0, returnCookie);
    res.json({ ok: true });
  }
  async function changePassword(req, res) {
    if (req.user.demo_store) reject(403, 'Demo passwords are managed by Store Core.');
    const current = validatePassword(req.body.current_password);
    if (req.body.new_password === current) reject(400, 'Choose a different password.');
    const updated = await hashPassword(req.body.new_password);
    await db.transaction(async tx => {
      const user = await tx.one('SELECT password_hash FROM users WHERE id = ?' + tx.lock, [req.user.id]);
      if (!await matchesPassword(current, user.password_hash)) reject(400, 'Current password is incorrect.');
      await tx.run('UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ?', [updated, req.user.id]);
      await tx.run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [req.user.id, req.tokenHash]);
    });
    res.json({ ok: true });
  }
  async function startDemo(req, res, operator = false) {
    if (operator) requireRole(req, 'platform');
    else limit('demo:' + req.ip, 50);
    const userId = operator ? demoOwner : demoGuest;
    const user = await db.one(userJoin + ' WHERE u.id = ? AND u.store_id = ? AND u.enabled = 1', [userId, operator ? demoStore : publicDemoStore]);
    if (!user || user.store_status !== 'active') reject(503, 'The pharmacy demo is temporarily unavailable.');
    const saved = operator ? rawToken(req) : null;
    const currentTime = nowSeconds();
    const current = tokenFrom(req);
    const raw = randomBytes(32).toString('hex');
    const repeat = await db.transaction(async tx => {
      const prior = current ? await tx.one('SELECT user_id FROM sessions WHERE token_hash = ? AND expires > ?', [current, currentTime]) : null;
      if (operator && prior?.user_id !== req.user.id) reject(401, 'Sign in to the platform again.');
      if (!operator && prior && prior.user_id !== demoGuest) reject(409, 'Use a private browser window to open the demo alongside your current sign-in.');
      if (!operator && prior?.user_id === demoGuest) return true;
      await tx.run('DELETE FROM sessions WHERE expires <= ?', [currentTime]);
      await tx.run('INSERT INTO sessions VALUES (?, ?, ?)', [digest(raw), user.id, currentTime + demoTTL]);
      return false;
    });
    if (!repeat) {
      cookie(res, saved || '', secure, saved ? demoTTL * 1000 : 0, returnCookie);
      cookie(res, raw, secure, demoTTL * 1000);
    }
    res.json(presentSession(user, timeZone));
  }
  async function returnFromDemo(req, res) {
    const saved = rawToken(req, returnCookie);
    if (req.user.id !== demoOwner || !saved) reject(403, 'Open the platform panel by signing in again.');
    const currentTime = nowSeconds();
    const user = await db.transaction(async tx => {
      const parent = await tx.one(userJoin + " JOIN sessions t ON t.user_id = u.id WHERE t.token_hash = ? AND t.expires > ? AND u.enabled = 1 AND u.role = 'platform' AND u.must_change = 0",
        [digest(saved), currentTime]);
      if (!parent) reject(401, 'Your platform session expired. Sign in again.');
      const remaining = await tx.one('SELECT expires FROM sessions WHERE token_hash = ?', [digest(saved)]);
      if (!remaining) reject(401, 'Your platform session expired. Sign in again.');
      await tx.run('DELETE FROM sessions WHERE token_hash = ?', [req.tokenHash]);
      return { ...parent, expires: remaining.expires };
    });
    cookie(res, '', secure, 0, returnCookie);
    cookie(res, saved, secure, (Number(user.expires) - currentTime) * 1000);
    res.json(presentSession(user, timeZone));
  }
  return { signIn, session, signOut, changePassword, startDemo, returnFromDemo };
}
export async function provisionOwner(db, config) {
  if (await db.one("SELECT id FROM users WHERE role = 'platform'")) return;
  if (!config.OWNER_EMAIL || !config.OWNER_INITIAL_PASSWORD) {
    throw new Error('Set OWNER_EMAIL and OWNER_INITIAL_PASSWORD to create the platform owner on first startup.');
  }
  const login = email(config.OWNER_EMAIL);
  const password = await hashPassword(config.OWNER_INITIAL_PASSWORD);
  try {
    await db.run('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [randomUUID(), null, login, 'Platform owner', 'platform', '[]', password, 1, 1]);
  } catch (error) {
    if (error.code !== 'ER_DUP_ENTRY' || !await db.one("SELECT id FROM users WHERE email = ? AND role = 'platform'", [login])) throw error;
  }
}
export async function resetPassword(tx, userId, hash) {
  await tx.run('UPDATE users SET password_hash = ?, must_change = 1 WHERE id = ?', [hash, userId]);
  await tx.run('DELETE FROM sessions WHERE user_id = ?', [userId]);
}
export function requireRole(req, role) {
  if (req.user.role !== role) reject(403, 'You do not have access to this module.');
}
export function requireAccess(req, ...permissionList) {
  if (req.user.role === 'platform' || !permissionList.some(item => req.user.permissions.includes(item))) {
    reject(403, 'You do not have access to this module.');
  }
}
