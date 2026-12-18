// Collector.club Dashboard (standalone, satu akun milik sendiri)
// Jalankan: node server.mjs  ->  http://127.0.0.1:3000
// Tanpa dependency: hanya Node.js >= 18 (fetch bawaan).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const BASE = (process.env.COLLECTOR_BASE_URL || 'https://collector.club').replace(/\/$/, '');
const DATA_DIR = path.join(__dirname, 'data');
const SNAPSHOT_FILE = path.join(DATA_DIR, 'snapshot.json');
const SESSION_FILE = path.join(DATA_DIR, 'session.enc.json');
const KEY_FILE = path.join(DATA_DIR, '.session-key');

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- penyimpanan ----------
function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJsonAtomic(file, obj, mode = 0o600) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, mode); } catch {}
}

function sessionKey() {
  if (process.env.SESSION_SECRET) {
    return crypto.scryptSync(process.env.SESSION_SECRET, 'collector-club-dashboard', 32);
  }
  let hex = null;
  try { hex = fs.readFileSync(KEY_FILE, 'utf8').trim(); } catch {}
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) {
    hex = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(KEY_FILE, hex, { mode: 0o600 });
    try { fs.chmodSync(KEY_FILE, 0o600); } catch {}
  }
  return Buffer.from(hex, 'hex');
}

function saveSession(session) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', sessionKey(), iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(session), 'utf8'), cipher.final()]);
  writeJsonAtomic(SESSION_FILE, {
    v: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: enc.toString('base64'),
    savedAt: new Date().toISOString(),
  });
}
function loadSession() {
  const raw = readJson(SESSION_FILE);
  if (!raw) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', sessionKey(), Buffer.from(raw.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(raw.tag, 'base64'));
    const dec = Buffer.concat([decipher.update(Buffer.from(raw.data, 'base64')), decipher.final()]);
    return { ...JSON.parse(dec.toString('utf8')), savedAt: raw.savedAt };
  } catch { return null; }
}
function clearSession() { try { fs.unlinkSync(SESSION_FILE); } catch {} }

// ---------- collector.club API ----------
function authHeaders(session) {
  const h = { accept: 'application/json', 'content-type': 'application/json' };
  if (session?.cookie) h.cookie = session.cookie;
  if (session?.token) h.authorization = `Bearer ${session.token}`;
  return h;
}

async function collector(pathname, { method = 'GET', body, session } = {}) {
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers: authHeaders(session),
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  const setCookie = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  return { status: res.status, json, text, setCookie };
}

function cookieHeader(setCookie) {
  return setCookie.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
}

function snapshotFrom({ profile, wallets, gifts, unread }) {
  const d = profile?.data || {};
  return {
    email: d.email || null,
    name: d.name || null,
    slug: d.dccProfile?.slug || null,
    displayName: d.dccProfile?.displayName || null,
    bio: d.dccProfile?.bio || null,
    accountCreatedAt: d.createdAt || null,
    wallets: Array.isArray(wallets?.data) ? wallets.data.map((w) => ({
      chain: w.chain, walletAddress: w.walletAddress, walletProvider: w.walletProvider,
      isPrimary: !!w.isPrimary, isEmbedded: !!w.isEmbedded, isVerified: !!w.isVerified,
      connectedAt: w.connectedAt || null,
    })) : [],
    gifts: gifts?.data ?? null,
    unreadNotifications: unread?.data ?? unread?.count ?? null,
    checkedAt: new Date().toISOString(),
  };
}

async function syncAccount(session) {
  const profile = await collector('/api/user/profile', { session });
  if (profile.status !== 200) {
    const err = new Error(profile.json?.error || profile.json?.message || `collector.club menolak (HTTP ${profile.status})`);
    err.status = profile.status;
    throw err;
  }
  const [wallets, gifts, unread] = await Promise.all([
    collector('/api/user/wallets', { session }).catch(() => ({ json: null })),
    collector('/api/arcade/gifts', { session }).catch(() => ({ json: null })),
    collector('/api/notifications/unread-count', { session }).catch(() => ({ json: null })),
  ]);
  const snapshot = snapshotFrom({ profile: profile.json, wallets: wallets.json, gifts: gifts.json, unread: unread.json });
  writeJsonAtomic(SNAPSHOT_FILE, snapshot);
  return snapshot;
}

async function sessionState() {
  const session = loadSession();
  const snapshot = readJson(SNAPSHOT_FILE);
  if (!session) return { connected: false, snapshot };
  const check = await collector('/api/auth/get-session', { session }).catch(() => null);
  const valid = check && check.status === 200 && check.json && (check.json.session || check.json.user);
  if (!valid) {
    clearSession();
    return { connected: false, snapshot, sessionExpired: true };
  }
  return {
    connected: true,
    snapshot,
    sessionSavedAt: session.savedAt || null,
    sessionExpiresAt: check.json.session?.expiresAt || null,
  };
}

// ---------- HTTP server ----------
const logs = [];
function log(type, message) {
  logs.push({ at: new Date().toISOString(), type, message });
  if (logs.length > 200) logs.splice(0, logs.length - 200);
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 64 * 1024) reject(new Error('Body terlalu besar')); else chunks.push(c); });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(new Error('JSON tidak valid')); }
    });
    req.on('error', reject);
  });
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
let lastOtpAt = 0;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return res.end(html);
    }

    if (req.method === 'GET' && url.pathname === '/api/dashboard') {
      const state = await sessionState();
      return sendJson(res, 200, { ok: true, ...state, logs });
    }

    if (req.method === 'POST' && url.pathname === '/api/send-otp') {
      const { email } = await readBody(req);
      if (!EMAIL_RE.test(String(email || ''))) return sendJson(res, 400, { ok: false, error: 'Email tidak valid' });
      if (Date.now() - lastOtpAt < 30_000) return sendJson(res, 429, { ok: false, error: 'Tunggu sebentar sebelum kirim OTP lagi ya' });
      lastOtpAt = Date.now();
      const r = await collector('/api/auth/email-otp/send-verification-otp', {
        method: 'POST', body: { email: String(email).trim(), type: 'sign-in' },
      });
      if (r.status !== 200) {
        log('error', `Kirim OTP ditolak collector.club (HTTP ${r.status})`);
        return sendJson(res, r.status, { ok: false, error: r.json?.message || r.json?.error || `collector.club menolak (HTTP ${r.status})` });
      }
      log('success', 'OTP terkirim ke email kamu, cek inbox ya');
      return sendJson(res, 200, { ok: true, logs });
    }

    if (req.method === 'POST' && url.pathname === '/api/login') {
      const { email, otp } = await readBody(req);
      if (!EMAIL_RE.test(String(email || ''))) return sendJson(res, 400, { ok: false, error: 'Email tidak valid' });
      if (!/^\d{4,8}$/.test(String(otp || '').trim())) return sendJson(res, 400, { ok: false, error: 'OTP harus 4-8 digit angka' });
      const r = await collector('/api/auth/sign-in/email-otp', {
        method: 'POST', body: { email: String(email).trim(), otp: String(otp).trim() },
      });
      if (r.status !== 200 || !r.json?.user) {
        log('error', `Login ditolak collector.club (HTTP ${r.status})`);
        return sendJson(res, r.status === 200 ? 401 : r.status, {
          ok: false, error: r.json?.message || r.json?.error || `Login ditolak (HTTP ${r.status})`,
        });
      }
      const session = { token: r.json.token || null, cookie: cookieHeader(r.setCookie) || null };
      const snapshot = await syncAccount(session);
      saveSession(session);
      log('success', `Login sukses sebagai ${snapshot.slug || snapshot.name || 'akun kamu'}, sesi tersimpan`);
      return sendJson(res, 200, { ok: true, connected: true, snapshot, logs });
    }

    if (req.method === 'POST' && url.pathname === '/api/refresh') {
      const session = loadSession();
      if (!session) return sendJson(res, 401, { ok: false, needLogin: true, error: 'Login OTP manual dulu ya' });
      try {
        const snapshot = await syncAccount(session);
        log('success', 'Data akun diperbarui dari collector.club');
        return sendJson(res, 200, { ok: true, connected: true, snapshot, logs });
      } catch (e) {
        if (e.status === 401 || e.status === 403) clearSession();
        log('error', `Refresh gagal: ${e.message}`);
        return sendJson(res, e.status || 502, { ok: false, needLogin: e.status === 401, error: e.message, logs });
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/username') {
      const { displayName } = await readBody(req);
      const name = String(displayName || '').trim();
      if (!name || name.length > 40) return sendJson(res, 400, { ok: false, error: 'Username tidak boleh kosong dan maksimal 40 karakter' });
      const session = loadSession();
      if (!session) return sendJson(res, 401, { ok: false, needLogin: true, error: 'Login OTP manual dulu ya, baru username bisa diganti' });
      const r = await collector('/api/user/profile', { method: 'PUT', body: { displayName: name }, session });
      if (r.status !== 200 || r.json?.success === false) {
        const msg = r.json?.error || r.json?.message || `collector.club menolak (HTTP ${r.status})`;
        log('error', `Ganti username ditolak: ${msg}`);
        return sendJson(res, r.status, { ok: false, error: msg, logs });
      }
      const snapshot = await syncAccount(session);
      log('success', `Username diganti menjadi ${snapshot.slug || name}`);
      return sendJson(res, 200, { ok: true, connected: true, snapshot, logs });
    }

    if (req.method === 'POST' && url.pathname === '/api/disconnect') {
      clearSession();
      log('info', 'Sesi tersimpan dihapus, dashboard terputus');
      return sendJson(res, 200, { ok: true, connected: false, snapshot: readJson(SNAPSHOT_FILE), logs });
    }

    if (req.method === 'POST' && url.pathname === '/api/clear-snapshot') {
      try { fs.unlinkSync(SNAPSHOT_FILE); } catch {}
      log('info', 'Snapshot tersimpan dihapus');
      return sendJson(res, 200, { ok: true, snapshot: null, logs });
    }

    return sendJson(res, 404, { ok: false, error: 'Tidak ditemukan' });
  } catch (e) {
    log('error', e.message);
    return sendJson(res, 500, { ok: false, error: e.message, logs });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Collector.club Dashboard jalan di http://${HOST}:${PORT}`);
  console.log('Satu akun milik sendiri, login OTP manual. Ctrl+C untuk berhenti.');
});
