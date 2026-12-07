// Servidor de cuentas y tops para "Sombras del Apocalipsis 3D".
// Sin dependencias: solo Node 16+.   Uso:  node server.js   (PORT=3000 por defecto)
"use strict";
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const PORT = +process.env.PORT || 3000;
const DATA = process.env.DATA_FILE || path.join(__dirname, "data.json");
const GAME = path.join(__dirname, "index.html");          // opcional: sirve el juego en "/"
const NAME_RE = /^[A-Za-z0-9_ñÑáéíóúÁÉÍÓÚ]{3,16}$/;
const FIELDS = ["kills", "pts", "rounds", "games"];

let db = { users: {}, tokens: {} };
try { db = JSON.parse(fs.readFileSync(DATA, "utf8")); db.users = db.users || {}; db.tokens = db.tokens || {}; } catch (e) {}
let dirty = false;
function persist() { if (!dirty) return; dirty = false; gdirty = true; try { const t = DATA + ".tmp"; fs.writeFileSync(t, JSON.stringify(db)); fs.renameSync(t, DATA); } catch (e) {} }
setInterval(persist, 2000).unref();

// Respaldo opcional en un Gist de GitHub (para hostings gratis que borran los archivos al dormir/reiniciar).
// Variables: GIST_ID y GITHUB_TOKEN (token con permiso "gist"). El Gist debe tener un archivo llamado data.json.
const GID = process.env.GIST_ID, GTK = process.env.GITHUB_TOKEN, GAPI = process.env.GIST_API || "https://api.github.com";
const GH = { Authorization: "Bearer " + GTK, "User-Agent": "sda3-server", Accept: "application/vnd.github+json" };
let gdirty = false, gbusy = false, gistOk = !(GID && GTK);       // sin Gist configurado: no hace nada
async function gistLoad() {
  if (!GID || !GTK) return;
  try {
    const r = await fetch(GAPI + "/gists/" + GID, { headers: GH });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const f = ((await r.json()).files || {})["data.json"];
    if (!f) throw new Error("el Gist no tiene un archivo data.json");
    let c = f.content; if (f.truncated && f.raw_url) c = await (await fetch(f.raw_url)).text();
    const d = JSON.parse(c || "{}");
    if (d && typeof d === "object") { db = { users: d.users || {}, tokens: d.tokens || {} }; gistOk = true; console.log("Datos cargados del Gist: " + Object.keys(db.users).length + " cuentas"); }
  } catch (e) { console.log("No pude leer el Gist (" + e.message + "). No guardaré nada en él hasta lograrlo."); }
}
async function gistPush(force) {
  if (!GID || !GTK || gbusy || !(gdirty || force)) return;
  if (!gistOk) { await gistLoad(); if (!gistOk) return; }          // nunca sobrescribe el Gist si no pudo leerlo antes
  gbusy = true; gdirty = false;
  try {
    const r = await fetch(GAPI + "/gists/" + GID, { method: "PATCH", headers: GH, body: JSON.stringify({ files: { "data.json": { content: JSON.stringify(db) } } }) });
    if (!r.ok) throw new Error("HTTP " + r.status);
  } catch (e) { gdirty = true; console.log("No pude guardar en el Gist: " + e.message); }
  gbusy = false;
}
setInterval(() => gistPush(), 20000).unref();
async function bye() { persist(); await gistPush(true); process.exit(0); }
process.on("SIGINT", bye);
process.on("SIGTERM", bye);

const sha = s => crypto.createHash("sha256").update(s).digest("hex");
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString("hex");

// límite de peticiones por IP
const hits = new Map();
function limited(ip, kind, max, ms) {
  const k = kind + "|" + ip, now = Date.now(), a = (hits.get(k) || []).filter(t => now - t < ms);
  if (a.length >= max) { hits.set(k, a); return true; }
  a.push(now); hits.set(k, a); return false;
}
setInterval(() => { const now = Date.now(); for (const [k, a] of hits) if (!a.length || now - a[a.length - 1] > 3600e3) hits.delete(k); }, 600e3).unref();

const pub = u => ({ n: u.n, kills: u.kills, pts: u.pts, best: u.best, rounds: u.rounds, games: u.games, bw: u.bw });
function newToken(key) {
  const t = crypto.randomBytes(24).toString("hex");
  db.tokens[sha(t)] = { u: key, e: Date.now() + 90 * 864e5 };
  const mine = Object.entries(db.tokens).filter(([, v]) => v.u === key).sort((a, b) => a[1].e - b[1].e);
  while (mine.length > 5) delete db.tokens[mine.shift()[0]];     // máx. 5 sesiones por cuenta
  dirty = true; return t;
}
function auth(tok) {
  const r = db.tokens[sha(String(tok || ""))];
  if (!r) return null;
  if (r.e < Date.now()) { delete db.tokens[sha(tok)]; dirty = true; return null; }
  return db.users[r.u] || null;
}

function send(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}
function body(req) {
  return new Promise((ok, no) => {
    let n = 0; const ch = [];
    req.on("data", c => { n += c.length; if (n > 4096) { no(new Error("big")); req.destroy(); } else ch.push(c); });
    req.on("end", () => { try { ok(JSON.parse(Buffer.concat(ch).toString() || "{}")); } catch (e) { no(e); } });
    req.on("error", no);
  });
}

const routes = {
  "POST /api/register"(b, ip) {
    if (limited(ip, "reg", 5, 3600e3)) return [429, { err: "Demasiados registros desde tu red. Intenta más tarde." }];
    const nm = String(b.name || "").trim(), pw = String(b.pw || ""), key = nm.toLowerCase();
    if (!NAME_RE.test(nm)) return [400, { err: "Usuario: de 3 a 16 letras, números o _" }];
    if (pw.length < 4 || pw.length > 64) return [400, { err: "La contraseña necesita entre 4 y 64 caracteres" }];
    if (db.users[key]) return [409, { err: "Ese usuario ya existe" }];
    const salt = crypto.randomBytes(12).toString("hex");
    db.users[key] = { n: nm, salt, hash: hashPw(pw, salt), created: Date.now(), last: Date.now(), kills: 0, pts: 0, best: 0, rounds: 0, games: 0, bw: 0 };
    dirty = true;
    return [200, { token: newToken(key), user: pub(db.users[key]) }];
  },
  "POST /api/login"(b, ip) {
    if (limited(ip, "login", 15, 600e3)) return [429, { err: "Demasiados intentos. Espera unos minutos." }];
    const key = String(b.name || "").trim().toLowerCase(), u = db.users[key], pw = String(b.pw || "");
    const ok = u && crypto.timingSafeEqual(Buffer.from(hashPw(pw, u.salt), "hex"), Buffer.from(u.hash, "hex"));
    if (!ok) return [401, { err: "Usuario o contraseña incorrectos" }];
    return [200, { token: newToken(key), user: pub(u) }];
  },
  "POST /api/sync"(b, ip) {
    const u = auth(b.token);
    if (!u) return [401, { err: "Sesión vencida", relogin: true }];
    const now = Date.now(), el = Math.min(21600, Math.max(1, (now - (u.last || now)) / 1000)), d = b.d || {};
    // límites razonables según el tiempo transcurrido (frena valores absurdos)
    const cap = { kills: 3 * el + 25, pts: 500 * el + 800, rounds: el / 15 + 2, games: el / 30 + 2 };
    for (const f of FIELDS) { const v = Math.floor(+d[f]); if (v > 0 && isFinite(v)) u[f] += Math.min(v, Math.floor(cap[f])); }
    const best = Math.floor(+d.best) || 0, bw = Math.floor(+d.bw) || 0;
    if (best > u.best && best <= u.best + cap.pts + 5000) u.best = best;
    if (bw > u.bw && bw <= u.bw + 3) u.bw = bw;
    u.last = now; dirty = true;
    return [200, { user: pub(u) }];
  },
  "GET /api/top"(b, ip, q) {
    const f = ["kills", "pts", "rounds"].includes(q.get("f")) ? q.get("f") : "kills";
    const list = Object.values(db.users).sort((a, b) => (b[f] - a[f]) || (b.kills - a.kills)).slice(0, 20).map(pub);
    return [200, { f, total: Object.keys(db.users).length, list }];
  },
  "GET /api/ping"() { return [200, { ok: true }]; }
};

const srv = http.createServer(async (req, res) => {
  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  const url = new URL(req.url, "http://x");
  if (req.method === "OPTIONS") return send(res, 204, {});
  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    return fs.readFile(GAME, (e, d) => { if (e) { res.writeHead(404); return res.end("Pon index.html junto a server.js para servir el juego."); } res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(d); });
  }
  const h = routes[req.method + " " + url.pathname];
  if (!h) return send(res, 404, { err: "No existe" });
  try {
    const b = req.method === "POST" ? await body(req) : {};
    if (req.method === "POST" && limited(ip, "any", 120, 60e3)) return send(res, 429, { err: "Demasiadas peticiones" });
    const [c, o] = h(b, ip, url.searchParams); send(res, c, o);
  } catch (e) { send(res, 400, { err: "Petición inválida" }); }
});
gistLoad().finally(() => srv.listen(PORT, () => console.log("Servidor listo en el puerto " + PORT)));
