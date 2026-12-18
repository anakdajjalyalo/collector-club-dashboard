// Tes lokal dengan mock collector.club: node test/mock-test.mjs
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let username = 'SpeedyTrader7534';

const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const json = body ? JSON.parse(body) : {};
    const send = (status, obj, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(obj));
    };
    if (req.url === '/api/auth/email-otp/send-verification-otp') {
      return json.type === 'sign-in' ? send(200, { success: true }) : send(400, { message: 'bad type' });
    }
    if (req.url === '/api/auth/sign-in/email-otp') {
      if (json.otp !== '123456') return send(401, { message: 'Invalid OTP' });
      return send(200, { token: 'test-token', user: { name: username, email: json.email } },
        { 'set-cookie': 'session=test-cookie; Path=/; HttpOnly' });
    }
    const authed = (req.headers.authorization === 'Bearer test-token') || (req.headers.cookie || '').includes('session=test-cookie');
    if (!authed) return send(401, { success: false, error: 'unauthorized' });
    if (req.url === '/api/auth/get-session') return send(200, { session: { expiresAt: '2027-01-01T00:00:00Z' }, user: { name: username } });
    if (req.url === '/api/user/profile' && req.method === 'GET') {
      return send(200, { success: true, data: { id: 'u1', name: username, email: 'a@b.com', createdAt: '2026-12-18', dccProfile: { slug: username, displayName: username, bio: null } } });
    }
    if (req.url === '/api/user/profile' && req.method === 'PUT') {
      if (json.displayName === 'taken') return send(409, { success: false, error: 'Username already taken' });
      username = json.displayName;
      return send(200, { success: true, data: { id: 'u1', name: username, email: 'a@b.com', dccProfile: { slug: username, displayName: username } } });
    }
    if (req.url === '/api/user/wallets') return send(200, { success: true, data: [{ chain: 'solana', walletAddress: 'ABC123', isPrimary: true, isEmbedded: true }] });
    if (req.url === '/api/arcade/gifts') return send(200, { success: true, data: { packs: [], progress: null } });
    if (req.url === '/api/notifications/unread-count') return send(200, { success: true, data: 2 });
    return send(404, { error: 'not found' });
  });
});

await new Promise((r) => mock.listen(0, '127.0.0.1', r));
const mockPort = mock.address().port;
fs.rmSync(path.join(root, 'data'), { recursive: true, force: true });

const app = spawn('node', ['server.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: '3199', COLLECTOR_BASE_URL: `http://127.0.0.1:${mockPort}` },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let appLog = '';
app.stdout.on('data', (d) => (appLog += d));
app.stderr.on('data', (d) => (appLog += d));

const call = async (method, pathname, body) => {
  const res = await fetch(`http://127.0.0.1:3199${pathname}`, {
    method, headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};
const assert = (cond, msg) => { if (!cond) throw new Error(`FAIL: ${msg}\n${appLog}`); console.log(`ok - ${msg}`); };

try {
  await new Promise((r) => setTimeout(r, 600));
  let r = await call('GET', '/api/dashboard');
  assert(r.json.connected === false, 'awal belum terhubung');
  r = await call('POST', '/api/send-otp', { email: 'a@b.com' });
  assert(r.status === 200, 'kirim OTP');
  r = await call('POST', '/api/login', { email: 'a@b.com', otp: '000000' });
  assert(r.status === 401, 'OTP salah ditolak');
  r = await call('POST', '/api/login', { email: 'a@b.com', otp: '123456' });
  assert(r.status === 200 && r.json.snapshot.slug === 'SpeedyTrader7534', 'login sukses + snapshot');
  assert(fs.existsSync(path.join(root, 'data', 'session.enc.json')), 'sesi tersimpan terenkripsi');
  const enc = fs.readFileSync(path.join(root, 'data', 'session.enc.json'), 'utf8');
  assert(!enc.includes('test-token') && !enc.includes('test-cookie'), 'token tidak plaintext di file sesi');
  r = await call('GET', '/api/dashboard');
  assert(r.json.connected === true, 'sesi pulih tanpa OTP lagi');
  r = await call('POST', '/api/username', { displayName: 'taken' });
  assert(r.status === 409 && /taken/i.test(r.json.error), 'username bentrok menampilkan error asli');
  r = await call('POST', '/api/username', { displayName: 'NamaCustomku' });
  assert(r.status === 200 && r.json.snapshot.slug === 'NamaCustomku', 'ganti username sukses');
  r = await call('POST', '/api/disconnect', {});
  assert(r.json.connected === false && !fs.existsSync(path.join(root, 'data', 'session.enc.json')), 'putuskan sesi menghapus file sesi');
  console.log('\nSEMUA TES LULUS');
} finally {
  app.kill();
  mock.close();
  fs.rmSync(path.join(root, 'data'), { recursive: true, force: true });
}
