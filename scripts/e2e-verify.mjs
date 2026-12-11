#!/usr/bin/env node
// End-to-end verification harness for the Poco(controller) -> Backend -> Redmi(executor) flow.
// Requires a running NEXORA backend (DATABASE_URL configured) and network access to it.
// Usage: BACKEND_URL=http://localhost:3000 node scripts/e2e-verify.mjs

import WebSocket from 'ws';

const BASE = process.env.BACKEND_URL || 'http://localhost:3000';
const BOOTSTRAP_TOKEN = process.env.BOOTSTRAP_TOKEN || 'test-bootstrap-token-0123456789abcdef0123456789';
const WS_BASE = BASE.replace(/^http/, 'ws');

async function api(method, path, headers = {}, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function main() {
  // 1. Bootstrap owner.
  await api('POST', '/api/v1/bootstrap/owner', { 'x-bootstrap-token': BOOTSTRAP_TOKEN }, {
    email: 'e2e@example.test', password: 'correct horse battery staple',
  });
  const login = await api('POST', '/api/v1/auth/login', {}, { email: 'e2e@example.test', password: 'correct horse battery staple' });
  const token = login.json.accessToken;
  const auth = { authorization: 'Bearer ' + token };

  // 2. Pair two devices.
  async function pair(name) {
    const p = await api('POST', '/api/v1/devices/pairings', auth);
    const code = p.json.code;
    const uid = 'e2e-' + Math.random().toString(36).slice(2);
    const r = await api('POST', '/api/v1/devices/pair', {}, { pairingCode: code, deviceUid: uid, name, platform: 'android' });
    return r.json;
  }
  const ctrl = await pair('Controller');
  const exec = await pair('Executor');
  console.log('paired controller', ctrl.device.id, 'executor', exec.device.id);

  // 3. Promote roles.
  await api('PATCH', `/api/v1/devices/${ctrl.device.id}/role`, auth, { role: 'controller' });
  await api('PATCH', `/api/v1/devices/${exec.device.id}/role`, auth, { role: 'primary_host' });

  const ctrlToken = ctrl.deviceToken;
  const execToken = exec.deviceToken;

  // 4. Connect both via WebSocket with secure handshake (token in first message).
  const ctrlWs = new WebSocket(`${WS_BASE}/api/v1/devices/${ctrl.device.id}/terminal/stream`);
  const execWs = new WebSocket(`${WS_BASE}/api/v1/devices/${exec.device.id}/terminal/stream`);

  await new Promise((resolve, reject) => {
    let openCount = 0;
    const onOpen = () => {
      openCount++;
      if (openCount === 2) resolve();
    };
    ctrlWs.on('open', onOpen);
    execWs.on('open', onOpen);
    ctrlWs.on('error', reject);
    execWs.on('error', reject);
  });

  // Secure handshake.
  ctrlWs.send(JSON.stringify({ type: 'auth', token: ctrlToken }));
  execWs.send(JSON.stringify({ type: 'auth', token: execToken }));

  await sleep(500);

  // 5. Controller sends a command.
  const clientTs = Date.now();
  const cmd = 'echo hello-nexora; sleep 0.2';
  ctrlWs.send(JSON.stringify({
    type: 'command',
    command: cmd,
    targetDeviceId: exec.device.id,
    requestId: 'e2e-1',
    clientTimestamp: clientTs,
  }));

  // 6. Executor receives exec_termux and reports result.
  execWs.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'exec_termux') {
      const receivedAt = Date.now();
      const startedAt = Date.now();
      // Simulate execution.
      setTimeout(() => {
        const completedAt = Date.now();
        execWs.send(JSON.stringify({
          type: 'result',
          runId: msg.runId,
          status: 'completed',
          exitCode: 0,
          stdout: 'hello-nexora\\n',
          stderr: '',
          executorReceivedAt: receivedAt,
          backendTimestamp: msg.backendTimestamp,
          startedAt,
          completedAt,
        }));
      }, 200);
    }
  });

  // 7. Controller waits for result and prints timings.
  const result = await new Promise((resolve) => {
    ctrlWs.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'result') resolve(msg);
    });
  });
  const totalMs = Date.now() - clientTs;
  console.log('RESULT', JSON.stringify(result, null, 2));
  console.log('Total RTT (client-measured):', totalMs, 'ms');
  console.log('Timings:', JSON.stringify(result.timings));

  ctrlWs.close();
  execWs.close();
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
PYEOF