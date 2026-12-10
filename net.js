// Capa de red CLONE XIT — script clásico, global `Net`.
// Se conecta a SU PROPIO origen (nunca localhost/IP/puerto fijo): funciona
// por el enlace público https y desde otros móviles. El servidor es la
// autoridad: aquí solo se recibe estado y se envía INPUT.
const Net = (() => {
  const params = new URLSearchParams(location.search);
  const state = {
    roomCode: (params.get('room') || 'LOBBY').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'LOBBY',
    myId: null,
    status: 'Conectando…',
    map: null,
    obs: [], // obstáculos del mapa (autoridad: servidor)
    spawns: [],
    players: new Map(), // id -> { x,z,y, tx,tz,ty, hp, aim, sc, k, al, w, am, coins }
    zombies: new Map(), // i -> { x,z, tx,tz, hp, st }
    pickups: new Map(), // i -> { x,z, k }
    wave: 0,
    inter: 0,
    ev: [], // eventos del servidor pendientes de consumir (shot, zk, ph…)
    connected: false,
  };

  const WCHAR = { p: 'pistol', s: 'shotgun', r: 'rifle' };
  let ws = null;
  let joinParams = null; // { room, map, prof }
  let lastInput = '';
  let lastInputAt = 0;

  function connect() {
    const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    try {
      ws = new WebSocket(proto + location.host);
    } catch (e) {
      scheduleReconnect();
      return;
    }
    ws.onopen = () => {
      state.connected = true;
      state.status = '';
      if (joinParams) ws.send(JSON.stringify({ t: 'join', ...joinParams }));
    };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch (err) { return; }
      if (!m || typeof m !== 'object') return;

      if (m.t === 'welcome') {
        state.myId = m.id;
        state.roomCode = m.room;
        state.map = m.map;
        state.status = '';
      } else if (m.t === 'full') {
        state.status = 'Sala llena';
      } else if (m.t === 'map') {
        state.map = m.m;
        state.obs = Array.isArray(m.obs) ? m.obs : [];
        state.spawns = Array.isArray(m.sp) ? m.sp : [];
        if (state.onMap) state.onMap(state);
      } else if (m.t === 'state') {
        applyState(m);
      }
    };
    ws.onclose = () => {
      state.connected = false;
      state.myId = null;
      state.status = 'Reconectando…';
      state.players.clear();
      state.zombies.clear();
      state.pickups.clear();
      lastInput = '';
      scheduleReconnect();
    };
    ws.onerror = () => { try { ws.close(); } catch (e) {} };
  }

  let reconnectTimer = null;
  function scheduleReconnect() {
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect(); // al reconectar, joinParams sigue guardado → vuelve a unirse a su sala
    }, 1500);
  }

  function applyState(m) {
    state.wave = m.w | 0;
    state.inter = m.it | 0;

    const seenP = new Set();
    if (Array.isArray(m.ps)) {
      for (const a of m.ps) {
        if (!Array.isArray(a) || a.length < 12) continue;
        const id = a[0];
        seenP.add(id);
        let p = state.players.get(id);
        if (!p) {
          p = { x: a[1], z: a[2], y: a[3], tx: a[1], tz: a[2], ty: a[3] };
          state.players.set(id, p);
        } else {
          p.tx = a[1]; p.tz = a[2]; p.ty = a[3];
        }
        p.hp = a[4]; p.aim = a[5]; p.sc = a[6]; p.k = a[7];
        p.al = a[8]; p.w = WCHAR[a[9]] || 'pistol'; p.am = a[10]; p.coins = a[11];
      }
    }
    for (const id of [...state.players.keys()]) if (!seenP.has(id)) state.players.delete(id);

    const seenZ = new Set();
    if (Array.isArray(m.zs)) {
      for (const a of m.zs) {
        if (!Array.isArray(a) || a.length < 5) continue;
        const i = a[0];
        seenZ.add(i);
        let z = state.zombies.get(i);
        if (!z) {
          z = { x: a[1], z: a[2], tx: a[1], tz: a[2], hp: a[3], st: a[4] };
          state.zombies.set(i, z);
        } else {
          z.tx = a[1]; z.tz = a[2]; z.hp = a[3]; z.st = a[4];
        }
      }
    }
    for (const i of [...state.zombies.keys()]) if (!seenZ.has(i)) state.zombies.delete(i);

    const seenK = new Set();
    if (Array.isArray(m.pk)) {
      for (const a of m.pk) {
        if (!Array.isArray(a) || a.length < 4) continue;
        seenK.add(a[0]);
        state.pickups.set(a[0], { x: a[1], z: a[2], k: a[3] });
      }
    }
    for (const i of [...state.pickups.keys()]) if (!seenK.has(i)) state.pickups.delete(i);

    if (Array.isArray(m.ev) && m.ev.length && state.ev.length < 200) {
      for (const ev of m.ev) state.ev.push(ev);
    }
  }

  function send(obj) {
    if (ws && ws.readyState === 1) {
      try { ws.send(JSON.stringify(obj)); } catch (e) {}
    }
  }

  // ---- API pública ----
  function join(room, map, prof) {
    joinParams = { room: room || state.roomCode, map: map || 'city', prof: prof || {} };
    state.roomCode = joinParams.room;
    if (ws && ws.readyState === 1) send({ t: 'join', ...joinParams });
    else connect();
  }

  // Input: dirección de movimiento en el plano del MUNDO (-1..1), ángulo de
  // mira y si corre. Se envía solo si cambió y como mucho 10 veces/s.
  function sendInput(mx, mz, aim, run) {
    const now = performance.now();
    const msg = JSON.stringify({
      t: 'input',
      mx: +mx.toFixed(2),
      mz: +mz.toFixed(2),
      a: +aim.toFixed(2),
      run: run ? 1 : 0,
    });
    if (msg === lastInput && now - lastInputAt < 120) return;
    lastInput = msg;
    lastInputAt = now;
    send(JSON.parse(msg));
  }

  const fire = () => send({ t: 'fire' });
  const jump = () => send({ t: 'jump' });
  const equip = (w) => send({ t: 'equip', w });
  const grab = (i) => send({ t: 'grab', i });
  const respawn = () => send({ t: 'respawn' });
  const sync = (prof) => send({ t: 'sync', ...prof });

  function drainEvents() {
    const ev = state.ev;
    state.ev = [];
    return ev;
  }

  // Suaviza las posiciones dibujadas hacia las del servidor (llamar cada frame).
  function smooth(dt) {
    const k = 1 - Math.exp(-12 * dt);
    for (const p of state.players.values()) {
      p.x += (p.tx - p.x) * k;
      p.z += (p.tz - p.z) * k;
      p.y += (p.ty - p.y) * k;
    }
    for (const z of state.zombies.values()) {
      z.x += (z.tx - z.x) * k;
      z.z += (z.tz - z.z) * k;
    }
  }

  return {
    state,
    join,
    sendInput,
    fire,
    jump,
    equip,
    grab,
    respawn,
    sync,
    drainEvents,
    smooth,
    onMap: null, // callback(state) al recibir datos del mapa
  };
})();