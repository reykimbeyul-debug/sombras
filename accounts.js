'use strict';
// Cuentas, estadísticas y tops del juego, guardadas en PostgreSQL (Render).
// Variables de entorno: DATABASE_URL (obligatoria), OWNER_NAMES (nombres de propietario, separados por coma).
const crypto = require('crypto');
let Pool = null;
try { Pool = require('pg').Pool; } catch (e) { console.error('[cuentas] falta el módulo pg: ejecuta npm install'); }
const OWNERS = (process.env.OWNER_NAMES || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const pool = Pool && process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === '0' ? false : { rejectUnauthorized: false }, max: 5 })
  : null;
const TOP_COLS = { kills: 'kills', pts: 'pts', rounds: 'rounds', games: 'games', best: 'best', bw: 'bw' };
const NAME_RE = /^[\p{L}\p{N}_ .-]{3,16}$/u;

async function init() {
  if (!pool) { console.error('[cuentas] falta DATABASE_URL: las cuentas no funcionarán'); return; }
  await pool.query(`CREATE TABLE IF NOT EXISTS users (
    name_lc TEXT PRIMARY KEY, name TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, token TEXT,
    kills INT NOT NULL DEFAULT 0, pts INT NOT NULL DEFAULT 0, rounds INT NOT NULL DEFAULT 0,
    games INT NOT NULL DEFAULT 0, best INT NOT NULL DEFAULT 0, bw INT NOT NULL DEFAULT 0,
    created BIGINT NOT NULL)`);
  await pool.query('CREATE INDEX IF NOT EXISTS users_kills ON users (kills DESC)');
  await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS uid INT');
  const hasUid = await pool.query('SELECT COUNT(*)::int AS n FROM users WHERE uid IS NOT NULL');
  if (hasUid.rows[0].n === 0) {
    // primera vez: el propietario recibe el 1 y las demás cuentas siguen por orden de creación
    await pool.query(`UPDATE users u SET uid = s.rn FROM (SELECT name_lc, ROW_NUMBER() OVER (ORDER BY (name_lc = ANY($1::text[])) DESC, created ASC) AS rn FROM users) s WHERE u.name_lc = s.name_lc`, [OWNERS]);
  }
  await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS users_uid ON users (uid)');
  await pool.query('CREATE SEQUENCE IF NOT EXISTS users_uid_seq');
  await pool.query(`SELECT setval('users_uid_seq', GREATEST(m,1), m>0) FROM (SELECT COALESCE(MAX(uid),0) AS m FROM users) t`);
  await pool.query(`CREATE TABLE IF NOT EXISTS clans (id SERIAL PRIMARY KEY, name TEXT NOT NULL, name_lc TEXT UNIQUE NOT NULL,
    tag TEXT NOT NULL, leader TEXT NOT NULL, created BIGINT NOT NULL)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS clan_members (name_lc TEXT PRIMARY KEY,
    clan_id INT NOT NULL REFERENCES clans(id) ON DELETE CASCADE, joined BIGINT NOT NULL)`);
  console.log('[cuentas] base de datos lista');
}

async function userByToken(token) {
  if (!token) return null;
  const q = await pool.query('SELECT * FROM users WHERE token=$1', [token]);
  return q.rows[0] || null;
}
async function clanView(id, me) {
  const c = await pool.query(`SELECT c.id, c.name, c.tag, c.leader,
      (SELECT COUNT(*) FROM clan_members m WHERE m.clan_id=c.id)::int AS members,
      COALESCE((SELECT SUM(u.kills) FROM users u JOIN clan_members m ON m.name_lc=u.name_lc WHERE m.clan_id=c.id),0)::int AS kills
    FROM clans c WHERE c.id=$1`, [id]);
  const r = c.rows[0];
  const roster = await pool.query(`SELECT u.name AS n, u.kills FROM clan_members m JOIN users u ON u.name_lc=m.name_lc
    WHERE m.clan_id=$1 ORDER BY u.kills DESC LIMIT 50`, [id]);
  return { id: r.id, name: r.name, tag: r.tag, leader: r.leader, members: r.members, kills: r.kills, roster: roster.rows, me: me.name === r.leader };
}
function publicUser(r) {
  return { uid: String(r.uid || 0).padStart(8, '0'), n: r.name, kills: r.kills, pts: r.pts, rounds: r.rounds, games: r.games, best: r.best, bw: r.bw, verified: OWNERS.includes(r.name_lc) };
}
function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((ok) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > 8192) req.destroy(); });
    req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { ok({}); } });
    req.on('error', () => ok({}));
  });
}
function num(v) { const n = Math.floor(Number(v) || 0); return n < 0 ? 0 : Math.min(n, 1e9); }
function hashPw(pw, salt) { return crypto.scryptSync(pw, salt, 32).toString('hex'); }

// Devuelve true si la petición era de la API (y ya fue respondida).
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/api/')) return false;
  if (req.method === 'OPTIONS') { send(res, 204, {}); return true; }
  if (url.pathname === '/api/ping') { send(res, 200, { ok: true }); return true; }
  if (!pool) { send(res, 503, { err: 'El servidor no tiene base de datos configurada.' }); return true; }
  try {
    if (url.pathname === '/api/register' && req.method === 'POST') {
      const b = await readBody(req);
      const name = String(b.name || '').trim(), pw = String(b.pw || '');
      if (!NAME_RE.test(name)) { send(res, 400, { err: 'Usuario de 3 a 16 caracteres: letras, números, espacios, _ . -' }); return true; }
      if (OWNERS.includes(name.toLowerCase())) { send(res, 403, { err: 'Ese nombre está reservado.' }); return true; }
      if (pw.length < 4 || pw.length > 32) { send(res, 400, { err: 'La contraseña debe tener de 4 a 32 caracteres.' }); return true; }
      const key = name.toLowerCase(), salt = crypto.randomBytes(16).toString('hex'), token = crypto.randomBytes(24).toString('hex');
      const q = await pool.query(
        'INSERT INTO users (name_lc, name, salt, hash, token, created, uid) VALUES ($1,$2,$3,$4,$5,$6,nextval(\'users_uid_seq\')) ON CONFLICT (name_lc) DO NOTHING RETURNING *',
        [key, name, salt, hashPw(pw, salt), token, Date.now()]);
      if (!q.rows.length) { send(res, 409, { err: 'Ese usuario ya existe.' }); return true; }
      send(res, 200, { token, user: publicUser(q.rows[0]) });
      return true;
    }
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const b = await readBody(req);
      const key = String(b.name || '').trim().toLowerCase(), pw = String(b.pw || '');
      const q = await pool.query('SELECT * FROM users WHERE name_lc=$1', [key]);
      const r = q.rows[0];
      if (!r || hashPw(pw, r.salt) !== r.hash) { send(res, 401, { err: 'Usuario o contraseña incorrectos.' }); return true; }
      const fresh = crypto.randomBytes(24).toString('hex');
      const t = await pool.query('UPDATE users SET token=COALESCE(token,$1) WHERE name_lc=$2 RETURNING token', [fresh, key]);
      send(res, 200, { token: t.rows[0].token, user: publicUser(r) });
      return true;
    }
    if (url.pathname === '/api/password' && req.method === 'POST') {
      const b = await readBody(req);
      const me = await userByToken(String(b.token || ''));
      if (!me) { send(res, 401, { err: 'Sesión caducada: vuelve a iniciar sesión.' }); return true; }
      if (hashPw(String(b.old || ''), me.salt) !== me.hash) { send(res, 401, { err: 'La contraseña actual no es correcta.' }); return true; }
      const npw = String(b.pw || '');
      if (npw.length < 4 || npw.length > 32) { send(res, 400, { err: 'La contraseña debe tener de 4 a 32 caracteres.' }); return true; }
      const salt = crypto.randomBytes(16).toString('hex');
      await pool.query('UPDATE users SET salt=$1, hash=$2 WHERE name_lc=$3', [salt, hashPw(npw, salt), me.name_lc]);
      send(res, 200, { ok: true });
      return true;
    }
    if (url.pathname === '/api/sync' && req.method === 'POST') {
      const b = await readBody(req), d = b.d || {};
      const q = await pool.query(
        `UPDATE users SET kills=kills+$2, pts=pts+$3, rounds=rounds+$4, games=games+$5,
           best=GREATEST(best,$6), bw=GREATEST(bw,$7)
         WHERE token=$1 AND token IS NOT NULL RETURNING *`,
        [String(b.token || ''), num(d.kills), num(d.pts), num(d.rounds), num(d.games), num(d.best), num(d.bw)]);
      if (!q.rows.length) { send(res, 401, { err: 'Sesión caducada: vuelve a iniciar sesión.' }); return true; }
      send(res, 200, { ok: true, user: publicUser(q.rows[0]) });
      return true;
    }
    if (url.pathname === '/api/top' && req.method === 'GET') {
      const col = TOP_COLS[url.searchParams.get('f')] || 'kills';
      const q = await pool.query(`SELECT * FROM users ORDER BY ${col} DESC, name_lc ASC LIMIT 50`);
      send(res, 200, { list: q.rows.map(publicUser) });
      return true;
    }
    if (url.pathname.startsWith('/api/clan/')) {
      const b = await readBody(req);
      const me = await userByToken(String(b.token || ''));
      if (!me) { send(res, 401, { err: 'Sesión caducada: vuelve a iniciar sesión.' }); return true; }
      const mem = await pool.query('SELECT clan_id FROM clan_members WHERE name_lc=$1', [me.name_lc]);
      const cur = mem.rows[0] ? mem.rows[0].clan_id : null;
      if (url.pathname === '/api/clan/mine') {
        if (!cur) { send(res, 200, { clan: null }); return true; }
        send(res, 200, { clan: await clanView(cur, me) }); return true;
      }
      if (url.pathname === '/api/clan/create') {
        if (cur) { send(res, 409, { err: 'Ya perteneces a un clan.' }); return true; }
        const name = String(b.name || '').trim(), tag = String(b.tag || '').trim();
        if (!/^[\p{L}\p{N}_ .-]{3,20}$/u.test(name)) { send(res, 400, { err: 'Nombre de 3 a 20 caracteres.' }); return true; }
        if (!/^[A-Za-z0-9]{2,5}$/.test(tag)) { send(res, 400, { err: 'Etiqueta de 2 a 5 letras o números.' }); return true; }
        const q = await pool.query(
          'INSERT INTO clans (name, name_lc, tag, leader, created) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (name_lc) DO NOTHING RETURNING id',
          [name, name.toLowerCase(), tag.toUpperCase(), me.name, Date.now()]);
        if (!q.rows.length) { send(res, 409, { err: 'Ya existe un clan con ese nombre.' }); return true; }
        await pool.query('INSERT INTO clan_members (name_lc, clan_id, joined) VALUES ($1,$2,$3)', [me.name_lc, q.rows[0].id, Date.now()]);
        send(res, 200, { ok: true, clan: await clanView(q.rows[0].id, me) }); return true;
      }
      if (url.pathname === '/api/clan/join') {
        if (cur) { send(res, 409, { err: 'Ya perteneces a un clan.' }); return true; }
        const id = Math.floor(Number(b.id) || 0);
        const c = await pool.query('SELECT (SELECT COUNT(*) FROM clan_members m WHERE m.clan_id=c.id)::int AS n FROM clans c WHERE c.id=$1', [id]);
        if (!c.rows.length) { send(res, 404, { err: 'Ese clan ya no existe.' }); return true; }
        if (c.rows[0].n >= 50) { send(res, 409, { err: 'El clan está lleno (50 miembros).' }); return true; }
        await pool.query('INSERT INTO clan_members (name_lc, clan_id, joined) VALUES ($1,$2,$3)', [me.name_lc, id, Date.now()]);
        send(res, 200, { ok: true, clan: await clanView(id, me) }); return true;
      }
      if (url.pathname === '/api/clan/leave') {
        if (!cur) { send(res, 409, { err: 'No perteneces a ningún clan.' }); return true; }
        await pool.query('DELETE FROM clan_members WHERE name_lc=$1', [me.name_lc]);
        const left = await pool.query('SELECT u.name, m.name_lc FROM clan_members m JOIN users u ON u.name_lc=m.name_lc WHERE m.clan_id=$1 ORDER BY m.joined ASC', [cur]);
        if (!left.rows.length) await pool.query('DELETE FROM clans WHERE id=$1', [cur]);
        else await pool.query('UPDATE clans SET leader=$2 WHERE id=$1 AND leader=$3', [cur, left.rows[0].name, me.name]);
        send(res, 200, { ok: true, clan: null }); return true;
      }
      send(res, 404, { err: 'Ruta no encontrada.' }); return true;
    }
    if (url.pathname === '/api/clans/top') {
      const b = await readBody(req);
      const by = b.f === 'members' ? 'members' : 'kills';
      const q = await pool.query(`SELECT c.id, c.name, c.tag, COUNT(m.name_lc)::int AS members,
          COALESCE(SUM(u.kills),0)::int AS kills
        FROM clans c LEFT JOIN clan_members m ON m.clan_id=c.id LEFT JOIN users u ON u.name_lc=m.name_lc
        GROUP BY c.id ORDER BY ${by} DESC, c.name ASC LIMIT 50`);
      send(res, 200, { list: q.rows }); return true;
    }
    send(res, 404, { err: 'Ruta no encontrada.' });
    return true;
  } catch (e) {
    console.error('[cuentas]', e.message);
    send(res, 500, { err: 'Error del servidor. Inténtalo de nuevo.' });
    return true;
  }
}

module.exports = { init, handle };
