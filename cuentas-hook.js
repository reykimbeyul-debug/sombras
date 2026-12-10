'use strict';
// Carga las cuentas, clanes y tops antes que el servidor del juego, sin tocar server.js.
// Inicio: node -r ./cuentas-hook.js server.js   (o npm start)
const http = require('http');
const acc = require('./accounts');
const orig = http.createServer;
http.createServer = function (...args) {
  const listener = typeof args[args.length - 1] === 'function' ? args.pop() : null;
  args.push(async (req, res) => {
    if (await acc.handle(req, res)) return;
    if (listener) listener(req, res);
  });
  return orig.apply(http, args);
};
acc.init().catch((e) => console.error('[cuentas] init', e.message));
