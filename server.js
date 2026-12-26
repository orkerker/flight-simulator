// Flight simulator server
//  - HTTP  (port 3000): the simulator, opened on this computer (http://localhost:3000)
//  - HTTPS (port 3443): the phone controller. Phone browsers only expose motion
//    sensors on secure pages, so we serve it with a self-signed certificate.
//  - WebSocket (/ws on both): relays phone input -> simulator, simulator state -> phone.

import express from 'express';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import selfsigned from 'selfsigned';
import QRCode from 'qrcode';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTTP_PORT = Number(process.env.PORT || 3000);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 3443);

// ---------- network addresses ----------
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (a.address.startsWith('169.254.')) continue; // link-local, useless
      out.push({ name, address: a.address });
    }
  }
  // Prefer typical home-network ranges and skip virtual adapters where possible.
  const score = (x) => {
    let s = 0;
    if (x.address.startsWith('192.168.')) s += 3;
    else if (x.address.startsWith('10.')) s += 2;
    else if (x.address.startsWith('172.')) s += 1;
    if (/vEthernet|VirtualBox|VMware|WSL|Hyper-V|docker|vbox/i.test(x.name)) s -= 5;
    return s;
  };
  return out.sort((a, b) => score(b) - score(a));
}

// ---------- certificate (cached on disk, regenerated when the IPs change) ----------
async function getCertificate(ips) {
  const dir = path.join(__dirname, 'certs');
  const keyFile = path.join(dir, 'key.pem');
  const certFile = path.join(dir, 'cert.pem');
  const metaFile = path.join(dir, 'meta.json');
  const wanted = ['127.0.0.1', ...ips].sort().join(',');
  try {
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    if (meta.ips === wanted && new Date(meta.expires) > new Date(Date.now() + 86400000)) {
      return { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) };
    }
  } catch { /* no cached cert */ }

  const notBefore = new Date(Date.now() - 86400000);
  const notAfter = new Date(notBefore);
  notAfter.setFullYear(notAfter.getFullYear() + 2);
  const altNames = [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }, ...ips.map((ip) => ({ type: 7, ip }))];
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'flight-sim.local' }], {
    keySize: 2048,
    algorithm: 'sha256',
    notBeforeDate: notBefore,
    notAfterDate: notAfter,
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames },
    ],
  });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(keyFile, pems.private);
  fs.writeFileSync(certFile, pems.cert);
  fs.writeFileSync(metaFile, JSON.stringify({ ips: wanted, expires: notAfter.toISOString() }));
  return { key: pems.private, cert: pems.cert };
}

// ---------- web app ----------
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.use('/lib/three', express.static(path.join(__dirname, 'node_modules/three/build')));
app.use('/lib/three-addons', express.static(path.join(__dirname, 'node_modules/three/examples/jsm')));
app.use('/lib/world-atlas', express.static(path.join(__dirname, 'node_modules/world-atlas'), { maxAge: '7d' }));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/phone', (req, res) => res.redirect('/phone/'));

// The phone page reports problems here so they show up in this console.
app.post('/api/log', express.text({ type: '*/*', limit: '8kb' }), (req, res) => {
  let msg = req.body;
  try { const j = JSON.parse(req.body); msg = `${j.text}  [${j.ua}]`; } catch { /* plain text */ }
  console.log(`  [${new Date().toLocaleTimeString()}] טלפון ${req.socket.remoteAddress}: ${String(msg).slice(0, 500)}`);
  res.sendStatus(204);
});

// Public address when shared through a tunnel (set by share.js, or PUBLIC_URL=https://...).
let publicUrl = process.env.PUBLIC_URL || null;
export function setPublicUrl(url) { publicUrl = url; }

const LOCAL_HOST = /^(localhost|127\.|\[?::1\]?|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

app.get('/api/info', async (req, res) => {
  const room = String(req.query.room || '').replace(/\D/g, '').slice(0, 6);
  const q = room ? `?room=${room}` : '';
  const host = req.get('x-forwarded-host') || req.get('host') || '';
  // Opened through the tunnel? Then the phone should use the same public address.
  const viaPublic = host && !LOCAL_HOST.test(host);
  const pub = viaPublic ? `https://${host}` : publicUrl;
  const lan = lanAddresses().map((x) => `https://${x.address}:${HTTPS_PORT}/phone/${q}`);
  const urls = pub ? [`${pub}/phone/${q}`, ...(viaPublic ? [] : lan)] : lan;
  const qr = urls.length ? await QRCode.toDataURL(urls[0], { margin: 1, width: 220 }) : null;
  res.json({ urls, qr, room, shareUrl: pub ? `${pub}/` : null, viaPublic });
});

// ---------- relay ----------
// Each simulator picks a pairing code (room); its phone joins with the same code,
// so several people can fly at once without controlling each other's aircraft.
const rooms = new Map(); // code -> { sims: Set, phones: Set }
// Shared world: every simulator's aircraft position goes to all other simulators.
const allSims = new Set();
let nextId = 1;

function roomOf(code) {
  if (!rooms.has(code)) rooms.set(code, { sims: new Set(), phones: new Set() });
  return rooms.get(code);
}
function send(ws, obj) {
  if (ws.readyState === 1) ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj));
}
function broadcast(set, data) { for (const ws of set) send(ws, data); }
function announce(code) {
  const r = rooms.get(code);
  if (!r) return;
  broadcast(r.sims, { type: 'status', phones: r.phones.size });
  broadcast(r.phones, { type: 'status', sims: r.sims.size });
  if (!r.sims.size && !r.phones.size) rooms.delete(code);
}

function attachWs(server) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws, req) => {
    ws.role = null;
    ws.addr = req.socket.remoteAddress;
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'hello') {
        if (ws.room) return;
        ws.role = msg.role === 'phone' ? 'phone' : 'sim';
        ws.room = String(msg.room || '').replace(/\D/g, '').slice(0, 6) || 'default';
        const r = roomOf(ws.room);
        (ws.role === 'phone' ? r.phones : r.sims).add(ws);
        if (ws.role === 'sim') { ws.id = nextId++; allSims.add(ws); send(ws, { type: 'welcome', id: ws.id }); }
        console.log(`  [${new Date().toLocaleTimeString()}] + ${ws.role === 'phone' ? 'טלפון' : 'סימולטור'} התחבר, קוד ${ws.room} (${ws.addr})`);
        announce(ws.room);
        return;
      }
      if (!ws.room) return;
      if (ws.role === 'sim' && (msg.type === 'pos' || msg.type === 'fx')) {
        // positions and weapon effects (shots, missiles) go to everyone else in the world
        if (msg.type === 'pos') msg.type = 'peer';
        msg.id = ws.id;
        const out = JSON.stringify(msg);
        for (const other of allSims) if (other !== ws) send(other, out);
        return;
      }
      if (ws.role === 'sim' && msg.type === 'hit') {
        // a shooter reports a hit on another player's aircraft: deliver it only to that player
        for (const other of allSims) {
          if (other.id === msg.target) send(other, { type: 'hit', from: ws.id, by: String(msg.by || '').slice(0, 20), weapon: msg.weapon, dmg: Number(msg.dmg) || 0 });
        }
        return;
      }
      // Phones talk to simulators and vice versa, only within the same code.
      const r = rooms.get(ws.room);
      if (!r) return;
      if (ws.role === 'phone') broadcast(r.sims, raw.toString());
      else broadcast(r.phones, raw.toString());
    });
    ws.on('close', () => {
      if (!ws.room) return;
      console.log(`  [${new Date().toLocaleTimeString()}] - ${ws.role === 'phone' ? 'טלפון' : 'סימולטור'} התנתק, קוד ${ws.room} (${ws.addr})`);
      const r = rooms.get(ws.room);
      if (r) { r.sims.delete(ws); r.phones.delete(ws); }
      if (allSims.delete(ws)) for (const other of allSims) send(other, { type: 'peer-leave', id: ws.id });
      announce(ws.room);
    });
  });
  // Drop dead connections (e.g. phone screen locked) so the status stays truthful.
  setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 5000).unref();
}

// ---------- start ----------
// In the cloud (HTTPS_PORT=0) the host terminates HTTPS itself, so only plain HTTP is served.
const CLOUD = HTTPS_PORT === 0;
const ips = CLOUD ? [] : lanAddresses();

const httpServer = http.createServer(app);
attachWs(httpServer);

function onListenError(port) {
  return (err) => {
    if (err.code === 'EADDRINUSE') console.error(`הפורט ${port} תפוס. האם השרת כבר רץ בחלון אחר?`);
    else console.error(err);
    process.exit(1);
  };
}
httpServer.on('error', onListenError(HTTP_PORT));

function printBanner() {
  console.log('\n  ✈  סימולטור הטיסה רץ\n');
  if (CLOUD) { console.log(`  מצב ענן: מאזין לפורט ${HTTP_PORT}\n`); return; }
  console.log(`  במחשב, פתח בדפדפן:   http://localhost:${HTTP_PORT}`);
  if (ips.length) {
    console.log('  בטלפון (אותה רשת WiFi), פתח:');
    for (const x of ips) console.log(`      https://${x.address}:${HTTPS_PORT}/phone/   (${x.name})`);
    console.log('  או סרוק את קוד ה-QR שמופיע במסך הסימולטור.');
    console.log('  הדפדפן בטלפון יזהיר על אישור אבטחה: לחץ "מתקדם" ואז "המשך לאתר".');
  } else {
    console.log('  לא נמצאה רשת מקומית. חבר את המחשב ל-WiFi כדי לחבר את הטלפון.');
  }
  console.log('');
}

if (CLOUD) {
  httpServer.listen(HTTP_PORT, printBanner);
} else {
  const { key, cert } = await getCertificate(ips.map((x) => x.address));
  const httpsServer = https.createServer({ key, cert }, app);
  attachWs(httpsServer);
  httpsServer.on('error', onListenError(HTTPS_PORT));
  httpServer.listen(HTTP_PORT, () => httpsServer.listen(HTTPS_PORT, printBanner));
}
