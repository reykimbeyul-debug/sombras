// CLONE XIT — one process: serves ./public (and the Three.js vendor files) and
// the game WebSocket on the same port. The SERVER is the authority: it owns
// positions, zombies, waves, health, ammo and scores. Clients send INPUT only.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 8000;
const PUBLIC = path.join(__dirname, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
};

const MOUNTS = [
  ['/vendor/three/', path.join(__dirname, 'node_modules', 'three', 'build')],
  ['/vendor/three-examples/', path.join(__dirname, 'node_modules', 'three', 'examples', 'jsm')],
];

const server = http.createServer((req, res) => {
  let rel;
  try {
    rel = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch (e) {
    res.writeHead(400);
    return res.end();
  }
  if (rel.endsWith('/')) rel += 'index.html';
  let root = PUBLIC;
  let sub = rel.slice(1);
  for (const [prefix, dir] of MOUNTS) {
    if (rel.startsWith(prefix)) {
      root = dir;
      sub = rel.slice(prefix.length);
      break;
    }
  }
  const file = path.normalize(path.join(root, sub));
  if (!file.startsWith(root + path.sep)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': rel.startsWith('/vendor/') || rel.startsWith('/models/') ? 'max-age=86400' : 'no-store',
    });
    res.end(data);
  });
});

// ============================ game constants ============================
const W = 240; // world is W x W metres (server units == scene units)
const TICK_MS = 50; // 20 authoritative updates per second
const MAX_PLAYERS = 8;
const PLAYER_R = 0.5;
const WALK = 4.2;
const RUN = 7.0;
const GRAVITY = 18;
const JUMP_V = 6.2;
const DETECT = 55; // zombie detection radius
const MAPS = ['city', 'forest', 'hospital', 'military', 'cemetery'];
const WEAPONS = {
  pistol: { dmg: 34, rate: 0.28, range: 45, spread: 0.07, pellets: 1, mag: 150 },
  shotgun: { dmg: 22, rate: 0.95, range: 20, spread: 0.24, pellets: 4, mag: 64 },
  rifle: { dmg: 41, rate: 0.12, range: 65, spread: 0.035, pellets: 1, mag: 240 },
};
const WIDX = { pistol: 0, shotgun: 1, rifle: 2 };
const WCHAR = ['p', 's', 'r']; // índice de arma -> letra enviada al cliente (net.js)

// ============================ map generation ============================
function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const r1 = (v) => Math.round(v * 10) / 10;

// Obstacle kinds: bld building, chn church, twr tower, wal wall, hos hospital
// wing, bar barracks, con container, fen fence, tre dead tree, rok rock,
// car wrecked vehicle, tmb tombstone, mai mausoleum, hou house, lam lamp,
// brk barricade, crt crate, hel crashed helicopter.
function genMap(id) {
  const rnd = mulberry32(hashStr('clonexit-' + id));
  const obs = [];
  const add = (k, x, z, w, d, h) =>
    obs.push({ k, x: r1(Math.max(6, Math.min(W - 6, x))), z: r1(Math.max(6, Math.min(W - 6, z))), w: r1(w), d: r1(d), h: r1(h) });
  const rr = (a, b) => a + rnd() * (b - a);

  if (id === 'city') {
    // 4x4 city blocks with streets between them; a plaza in the middle.
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        const cx = 34 + i * 58;
        const cz = 34 + j * 58;
        if (i === 1 && j === 1) continue; // plaza
        if (i === 2 && j === 0) continue; // church lot
        add('bld', cx + rr(-4, 4), cz + rr(-4, 4), rr(24, 38), rr(24, 38), rr(10, 26));
      }
    }
    add('chn', 34 + 2 * 58, 34, 22, 38, 26); // gothic church
    add('twr', 34 + 2 * 58 + 14, 34 - 16, 8, 8, 34);
    for (let n = 0; n < 12; n++) add('car', rr(20, W - 20), rr(20, W - 20), 4.6, 2.2, 1.6);
    for (let n = 0; n < 10; n++) add('lam', rr(24, W - 24), rr(24, W - 24), 0.5, 0.5, 5);
    for (let n = 0; n < 6; n++) add('brk', rr(30, W - 30), rr(30, W - 30), 3, 1, 1.2);
  } else if (id === 'forest') {
    for (let n = 0; n < 74; n++) add('tre', rr(10, W - 10), rr(10, W - 10), 1.6, 1.6, rr(8, 15));
    for (let n = 0; n < 12; n++) add('rok', rr(10, W - 10), rr(10, W - 10), rr(2.5, 5), rr(2.5, 5), rr(1, 2.6));
    add('hou', 60, 170, 12, 9, 5);
    add('hou', 180, 60, 10, 12, 5);
    add('hou', 150, 180, 14, 8, 4.5);
    for (let n = 0; n < 6; n++) add('crt', rr(20, W - 20), rr(20, W - 20), 1.2, 1.2, 1.2);
    for (let n = 0; n < 4; n++) add('car', rr(30, W - 30), rr(30, W - 30), 4.6, 2.2, 1.6);
  } else if (id === 'hospital') {
    // three ward blocks joined by corridor walls, ambulances outside
    add('hos', 70, 70, 46, 22, 12);
    add('hos', 70, 130, 22, 46, 12);
    add('hos', 130, 100, 46, 22, 14);
    add('wal', 100, 100, 26, 1.2, 4);
    add('wal', 100, 124, 1.2, 26, 4);
    add('wal', 150, 60, 1.2, 30, 4);
    add('bld', 190, 180, 30, 24, 10);
    add('bld', 40, 190, 24, 20, 8);
    for (let n = 0; n < 5; n++) add('car', rr(30, W - 30), rr(150, W - 30), 5.2, 2.3, 2.2);
    for (let n = 0; n < 8; n++) add('crt', rr(20, W - 20), rr(20, W - 150), 1.2, 1.2, 1.2);
    for (let n = 0; n < 6; n++) add('lam', rr(24, W - 24), rr(24, W - 24), 0.5, 0.5, 5);
    for (let n = 0; n < 10; n++) add('tre', rr(10, W - 10), rr(10, W - 10), 1.4, 1.4, rr(7, 11));
  } else if (id === 'military') {
    // perimeter fence with gaps, barracks, containers, watchtowers
    const g = 26; // gap half-width at the middle of each side
    const mid = W / 2;
    add('fen', (g + mid) / 2 + 4, 12, mid - g, 0.6, 2.6);
    add('fen', mid + (mid - g) / 2 + 4, 12, mid - g, 0.6, 2.6);
    add('fen', (g + mid) / 2 + 4, W - 12, mid - g, 0.6, 2.6);
    add('fen', mid + (mid - g) / 2 + 4, W - 12, mid - g, 0.6, 2.6);
    add('fen', 12, (g + mid) / 2 + 4, 0.6, mid - g, 2.6);
    add('fen', 12, mid + (mid - g) / 2 + 4, 0.6, mid - g, 2.6);
    add('fen', W - 12, (g + mid) / 2 + 4, 0.6, mid - g, 2.6);
    add('fen', W - 12, mid + (mid - g) / 2 + 4, 0.6, mid - g, 2.6);
    add('bar', 60, 60, 26, 12, 6);
    add('bar', 180, 60, 26, 12, 6);
    add('bar', 60, 180, 26, 12, 6);
    add('bar', 180, 180, 14, 26, 6);
    add('con', 110, 90, 6.2, 2.6, 2.6);
    add('con', 128, 96, 6.2, 2.6, 2.6);
    add('con', 116, 150, 6.2, 2.6, 2.6);
    add('con', 90, 120, 2.6, 6.2, 2.6);
    add('twr', 34, 34, 5, 5, 13);
    add('twr', W - 34, W - 34, 5, 5, 13);
    add('hel', 150, 120, 10, 10, 3);
    for (let n = 0; n < 10; n++) add('crt', rr(30, W - 30), rr(30, W - 30), 1.2, 1.2, 1.2);
    for (let n = 0; n < 4; n++) add('car', rr(40, W - 40), rr(40, W - 40), 4.6, 2.2, 1.8);
  } else {
    // cemetery: walled graveyard, tombstone rows, mausoleums, church, village
    add('chn', 120, 46, 20, 34, 24);
    add('twr', 134, 30, 7, 7, 30);
    add('wal', 78, 140, 1.2, 76, 3);
    add('wal', 162, 140, 1.2, 76, 3);
    add('wal', 120, 102, 84, 1.2, 3);
    add('wal', 92, 178, 28, 1.2, 3);
    add('wal', 148, 178, 28, 1.2, 3);
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 6; j++) {
        if (rnd() < 0.18) continue;
        add('tmb', 88 + i * 13, 112 + j * 11, 1.3, 0.45, rr(1.5, 2.2));
      }
    }
    add('mai', 70, 120, 7, 7, 5.5);
    add('mai', 172, 150, 7, 7, 5.5);
    add('hou', 40, 50, 13, 10, 6);
    add('hou', 44, 200, 12, 9, 5.5);
    add('hou', 200, 60, 13, 10, 6);
    add('hou', 196, 205, 11, 11, 5);
    add('hou', 120, 215, 14, 9, 5.5);
    for (let n = 0; n < 14; n++) add('tre', rr(10, W - 10), rr(10, W - 10), 1.5, 1.5, rr(8, 13));
    for (let n = 0; n < 6; n++) add('lam', rr(24, W - 24), rr(24, W - 24), 0.5, 0.5, 5);
    for (let n = 0; n < 5; n++) add('car', rr(30, W - 30), rr(30, W - 30), 4.6, 2.2, 1.6);
  }
  const spawns = [
    [16, 16], [W - 16, 16], [16, W - 16], [W - 16, W - 16],
    [W / 2, 14], [W / 2, W - 14], [14, W / 2], [W - 14, W / 2],
  ];
  return { obs, spawns };
}

function collide(x, z, r, obs) {
  for (let i = 0; i < obs.length; i++) {
    const o = obs[i];
    if (Math.abs(x - o.x) < o.w / 2 + r && Math.abs(z - o.z) < o.d / 2 + r) return true;
  }
  return false;
}

function moveEnt(e, dx, dz, r, obs) {
  const nx = e.x + dx;
  if (!collide(nx, e.z, r, obs)) e.x = nx;
  const nz = e.z + dz;
  if (!collide(e.x, nz, r, obs)) e.z = nz;
  e.x = Math.max(2, Math.min(W - 2, e.x));
  e.z = Math.max(2, Math.min(W - 2, e.z));
}

// ============================ rooms ============================
const rooms = new Map(); // code -> room
let nextId = 1;
let nextZ = 1;
let nextP = 1;

function cleanRoom(code) {
  const c = String(code || 'LOBBY').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  return c || 'LOBBY';
}
function clampN(v, a, b) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(a, Math.min(b, n)) : a;
}

function getRoom(code, mapId) {
  let room = rooms.get(code);
  if (!room) {
    const map = genMap(MAPS.includes(mapId) ? mapId : 'city');
    room = {
      code,
      map: MAPS.includes(mapId) ? mapId : 'city',
      obs: map.obs,
      spawns: map.spawns,
      players: new Map(),
      zombies: new Map(),
      pickups: new Map(),
      wave: 0,
      inter: 4, // seconds until the first wave
      ev: [],
    };
    rooms.set(code, room);
  }
  return room;
}

function startWave(room) {
  room.wave++;
  const n = Math.min(6 + room.wave * 3, 28);
  const hp = 70 + room.wave * 18;
  const spd = Math.min(1.5 + room.wave * 0.1, 3.4);
  for (let i = 0; i < n; i++) {
    const s = room.spawns[(Math.random() * room.spawns.length) | 0];
    room.zombies.set(nextZ, {
      i: nextZ++,
      x: s[0] + (Math.random() - 0.5) * 8,
      z: s[1] + (Math.random() - 0.5) * 8,
      hp,
      spd: spd * (0.85 + Math.random() * 0.3),
      st: 0, // 0 wander, 1 chase, 2 attack
      tgt: null,
      atk: 0,
      wander: Math.random() * Math.PI * 2,
      wt: 0,
    });
  }
  // supply drops
  const drops = 3 + Math.min(room.wave, 5);
  for (let i = 0; i < drops; i++) {
    let x, z, tries = 0;
    do {
      x = 12 + Math.random() * (W - 24);
      z = 12 + Math.random() * (W - 24);
      tries++;
    } while (collide(x, z, 1, room.obs) && tries < 30);
    room.pickups.set(nextP, { i: nextP++, x: r1(x), z: r1(z), k: (Math.random() * 3) | 0 });
  }
  room.ev.push({ e: 'wave', n: room.wave });
}

function fire(room, p) {
  const wname = p.w;
  const wp = WEAPONS[wname];
  if (!wp || p.fireCd > 0 || !p.alive) return;
  if ((p.am[wname] | 0) <= 0) {
    p.fireCd = 0.3;
    room.ev.push({ e: 'dry', i: p.id });
    return;
  }
  p.am[wname]--;
  p.fireCd = wp.rate;
  const fx = Math.sin(p.aim);
  const fz = Math.cos(p.aim);
  const hits = [];
  for (const z of room.zombies.values()) {
    const dx = z.x - p.x;
    const dz = z.z - p.z;
    const dist = Math.hypot(dx, dz);
    if (dist > wp.range || dist < 0.001) continue;
    const dot = (dx / dist) * fx + (dz / dist) * fz;
    const ang = Math.acos(Math.max(-1, Math.min(1, dot)));
    if (ang < wp.spread + 0.12) hits.push({ z, dist });
  }
  hits.sort((a, b) => a.dist - b.dist);
  const n = Math.min(wp.pellets, hits.length);
  for (let i = 0; i < n; i++) {
    const z = hits[i].z;
    z.hp -= wp.dmg;
    z.st = 1;
    z.tgt = p.id;
    room.ev.push({ e: 'zh', i: z.i, x: r1(z.x), z: r1(z.z) });
    if (z.hp <= 0) {
      room.zombies.delete(z.i);
      p.sc += 100;
      p.k++;
      p.coins += 10;
      room.ev.push({ e: 'zk', i: z.i, x: r1(z.x), z: r1(z.z), by: p.id });
    }
  }
  room.ev.push({ e: 'shot', i: p.id, x: r1(p.x), z: r1(p.z), a: r1(p.aim), w: WIDX[wname] });
}

const wss = new WebSocketServer({ server, maxPayload: 2048 });

wss.on('connection', (ws) => {
  ws.id = nextId++;
  ws.room = null;
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch (e) {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.t === 'join' && !ws.room) {
      const code = cleanRoom(msg.room);
      const mapId = MAPS.includes(msg.map) ? msg.map : 'city';
      const room = getRoom(code, mapId);
      if (room.players.size >= MAX_PLAYERS) {
        ws.send(JSON.stringify({ t: 'full' }));
        return;
      }
      // Casual profile hand-off from the client (see AGENTS.md: real accounts
      // that sync between devices need a backend — the intro's `auth` option).
      const prof = msg.prof && typeof msg.prof === 'object' ? msg.prof : {};
      const own = Array.isArray(prof.own) ? prof.own.filter((w) => WEAPONS[w]).slice(0, 3) : ['pistol'];
      if (!own.length) own.push('pistol');
      const am = {};
      for (const w of own) am[w] = clampN((prof.am || {})[w], 0, WEAPONS[w].mag);
      if (am[own[0]] === 0) am[own[0]] = 48;
      const wEquipped = own.includes(prof.w) ? prof.w : own[0];
      ws.room = code;
      room.players.set(ws.id, {
        id: ws.id,
        x: W / 2 + (Math.random() - 0.5) * 10,
        z: W / 2 + (Math.random() - 0.5) * 10,
        y: 0,
        vy: 0,
        hp: 100,
        alive: 1,
        aim: 0,
        mx: 0,
        mz: 0,
        run: 0,
        sc: clampN(prof.sc, 0, 1e9) | 0,
        k: clampN(prof.k, 0, 1e9) | 0,
        coins: clampN(prof.coins, 0, 1e9) | 0,
        own,
        am,
        w: wEquipped,
        fireCd: 0,
      });
      ws.send(JSON.stringify({ t: 'welcome', id: ws.id, room: code, map: room.map }));
      ws.send(JSON.stringify({ t: 'map', m: room.map, obs: room.obs, sp: room.spawns }));
    } else if (!ws.room) {
      return;
    } else {
      const room = rooms.get(ws.room);
      if (!room) return;
      const p = room.players.get(ws.id);
      if (!p) return;

      if (msg.t === 'input') {
        p.mx = clampN(msg.mx, -1, 1);
        p.mz = clampN(msg.mz, -1, 1);
        const a = Number(msg.a);
        p.aim = Number.isFinite(a) ? ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) : p.aim;
        p.run = msg.run ? 1 : 0;
      } else if (msg.t === 'fire') {
        fire(room, p);
      } else if (msg.t === 'equip' && p.alive) {
        if (p.own.includes(msg.w)) p.w = msg.w;
      } else if (msg.t === 'jump' && p.alive && p.y <= 0.01) {
        p.vy = JUMP_V;
      } else if (msg.t === 'grab' && p.alive) {
        const pk = room.pickups.get(msg.i);
        if (pk && Math.hypot(pk.x - p.x, pk.z - p.z) < 3) {
          room.pickups.delete(pk.i);
          if (pk.k === 0) {
            p.am[p.w] = Math.min(WEAPONS[p.w].mag, (p.am[p.w] | 0) + 36);
            room.ev.push({ e: 'got', i: p.id, k: 0 });
          } else if (pk.k === 1) {
            p.hp = Math.min(100, p.hp + 35);
            room.ev.push({ e: 'got', i: p.id, k: 1 });
          } else {
            p.coins += 25;
            p.sc += 50;
            room.ev.push({ e: 'got', i: p.id, k: 2 });
          }
        }
      } else if (msg.t === 'respawn' && !p.alive) {
        p.alive = 1;
        p.hp = 100;
        p.y = 0;
        p.vy = 0;
        p.x = W / 2 + (Math.random() - 0.5) * 10;
        p.z = W / 2 + (Math.random() - 0.5) * 10;
        room.ev.push({ e: 'rs', i: p.id });
      } else if (msg.t === 'sync') {
        // persist progression back into the player's profile numbers
        if (msg.coins != null) p.coins = clampN(msg.coins, 0, 1e9) | 0;
        if (msg.sc != null) p.sc = clampN(msg.sc, 0, 1e9) | 0;
        if (msg.k != null) p.k = clampN(msg.k, 0, 1e9) | 0;
        if (Array.isArray(msg.own)) {
          const o = msg.own.filter((w) => WEAPONS[w]).slice(0, 3);
          if (o.length) p.own = o;
        }
        if (msg.am && typeof msg.am === 'object') {
          for (const w of p.own) p.am[w] = clampN(msg.am[w], 0, WEAPONS[w].mag);
        }
        if (p.own.includes(msg.w)) p.w = msg.w;
      }
    }
  });

  ws.on('close', () => {
    const room = ws.room && rooms.get(ws.room);
    if (room) {
      room.players.delete(ws.id);
      if (room.players.size === 0) rooms.delete(ws.room);
    }
    ws.room = null;
  });
  ws.on('error', () => {
    const room = ws.room && rooms.get(ws.room);
    if (room) room.players.delete(ws.id);
    ws.room = null;
  });
});

// ============================ authoritative tick ============================
let last = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min((now - last) / 1000, 0.2);
  last = now;

  for (const room of rooms.values()) {
    // players: integrate input, gravity
    for (const p of room.players.values()) {
      p.fireCd = Math.max(0, p.fireCd - dt);
      if (!p.alive) continue;
      const mag = Math.hypot(p.mx, p.mz);
      if (mag > 0.01) {
        const spd = (p.run ? RUN : WALK) * Math.min(mag, 1);
        moveEnt(p, (p.mx / mag) * spd * dt, (p.mz / mag) * spd * dt, PLAYER_R, room.obs);
      }
      if (p.y > 0 || p.vy > 0) {
        p.vy -= GRAVITY * dt;
        p.y += p.vy * dt;
        if (p.y <= 0) {
          p.y = 0;
          p.vy = 0;
        }
      }
    }

    // zombies: AI (wander / chase / attack), obstacle sliding, separation
    const players = [...room.players.values()].filter((p) => p.alive);
    for (const z of room.zombies.values()) {
      z.atk = Math.max(0, z.atk - dt);
      // pick / refresh target
      let tgt = z.tgt != null ? room.players.get(z.tgt) : null;
      if (!tgt || !tgt.alive || Math.hypot(tgt.x - z.x, tgt.z - z.z) > DETECT * 1.6) {
        tgt = null;
        let best = DETECT;
        for (const p of players) {
          const d = Math.hypot(p.x - z.x, p.z - z.z);
          if (d < best) {
            best = d;
            tgt = p;
          }
        }
        z.tgt = tgt ? tgt.id : null;
      }
      let dx = 0;
      let dz = 0;
      if (tgt) {
        z.st = 1;
        const d = Math.hypot(tgt.x - z.x, tgt.z - z.z);
        if (d > 1.6) {
          dx = ((tgt.x - z.x) / d) * z.spd;
          dz = ((tgt.z - z.z) / d) * z.spd;
        } else {
          z.st = 2;
          if (z.atk <= 0) {
            z.atk = 1.1;
            tgt.hp -= 8 + room.wave;
            room.ev.push({ e: 'ph', i: tgt.id, x: r1(z.x), z: r1(z.z) });
            if (tgt.hp <= 0) {
              tgt.hp = 0;
              tgt.alive = 0;
              room.ev.push({ e: 'pd', i: tgt.id });
            }
          }
        }
      } else {
        z.st = 0;
        z.wt -= dt;
        if (z.wt <= 0) {
          z.wt = 2 + Math.random() * 3;
          z.wander = Math.random() * Math.PI * 2;
        }
        dx = Math.sin(z.wander) * z.spd * 0.35;
        dz = Math.cos(z.wander) * z.spd * 0.35;
      }
      // separation from other zombies (cheap, n <= 28)
      for (const o of room.zombies.values()) {
        if (o.i === z.i) continue;
        const ox = z.x - o.x;
        const oz = z.z - o.z;
        const d2 = ox * ox + oz * oz;
        if (d2 < 0.81 && d2 > 0.0001) {
          const d = Math.sqrt(d2);
          dx += (ox / d) * 1.2;
          dz += (oz / d) * 1.2;
        }
      }
      moveEnt(z, dx * dt, dz * dt, 0.45, room.obs);
    }

    // waves
    if (room.inter > 0) {
      room.inter -= dt;
      if (room.inter <= 0) {
        room.inter = 0;
        startWave(room);
      }
    } else if (room.zombies.size === 0 && room.players.size > 0) {
      room.inter = 8;
      room.ev.push({ e: 'next', s: 8 });
    }

    // broadcast one small state message per client per tick
    if (room.ev.length > 400) room.ev.length = 0; // safety cap
    const ev = room.ev;
    room.ev = [];
    for (const ws of wss.clients) {
      if (ws.room !== room.code || ws.readyState !== 1) continue;
      const ps = [];
      for (const p of room.players.values()) {
        ps.push([
          p.id, r1(p.x), r1(p.z), r1(p.y), p.hp | 0,
          Math.round(p.aim * 100) / 100, p.sc, p.k, p.alive,
          WCHAR[WIDX[p.w]] || 'p', p.am[p.w] | 0, p.coins,
        ]);
      }
      const zs = [];
      for (const z of room.zombies.values()) {
        zs.push([z.i, r1(z.x), r1(z.z), z.hp | 0, z.st]);
      }
      const pk = [];
      for (const q of room.pickups.values()) {
        pk.push([q.i, q.x, q.z, q.k]);
      }
      ws.send(JSON.stringify({
        t: 'state',
        w: room.wave,
        it: Math.ceil(room.inter),
        ps,
        zs,
        pk,
        ev,
      }));
    }
  }
}, TICK_MS);

// Ping every 25 s: keeps the connection alive through the public link and
// drops dead clients.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) {
      ws.terminate();
      continue;
    }
    ws.alive = false;
    ws.ping();
  }
}, 25000);

const HOST = process.env.HOST || '127.0.0.1';
server.listen(PORT, HOST, () => {
  console.log('CLONE XIT server on http://' + HOST + ':' + PORT);
});
