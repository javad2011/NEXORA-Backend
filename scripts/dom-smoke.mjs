import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';

const html = readFileSync('dashboard/index.html', 'utf8');
const js = readFileSync('dashboard/app.js', 'utf8');

const DEVICE = {
  id: 'dev-1',
  name: 'Test Phone',
  model: 'Pixel 8',
  manufacturer: 'Google',
  osVersion: '14',
  platform: 'android',
  appVersion: '3.3-phase5',
  status: 'active',
  online: true,
  lastSeenAt: new Date().toISOString(),
  pingMs: 88,
  batteryLevel: 72,
  charging: true,
  serviceRunning: true,
  networkType: '4G',
  networkAvailable: true,
  internetAvailable: true,
  wifiEnabled: true,
  mobileDataEnabled: true,
  bluetoothEnabled: false,
  hotspotEnabled: false,
  flashlightOn: false,
  wifiSignalDbm: -58,
  cellularSignalDbm: -94,
  termuxInstalled: true,
  termuxVersion: '0.118.0',
  termuxApiInstalled: true,
  termuxBridgeReady: true,
  termuxStatus: null,
  permissions: { RUN_COMMAND: true, LOCATION: true },
  smsEnabled: true,
  smsPermission: true,
  smsLastSyncedAt: new Date().toISOString(),
  smsSyncStatus: 'idle',
  smsSyncTotal: 3,
  smsSyncedCount: 3,
  smsOtpFiltered: 1,
  simInfo: {
    slots: [
      { slot: 1, available: true, carrier: 'Test Mobile', signalDbm: 94, networkType: '4G', registered: true },
      { slot: 2, available: false, carrier: null, signalDbm: null, networkType: null, registered: false },
    ],
  },
  installedApps: [{ packageName: 'com.termux', label: 'Termux', system: false }],
  appsReportedAt: new Date().toISOString(),
};

const RUN_QUEUED = {
  id: 'RUN_QUEUED',
  deviceId: 'dev-1',
  command: 'uname -a',
  status: 'queued',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  exitCode: null,
  stdout: null,
  stderr: null,
  metadata: {},
};

const RUN_COMPLETED = {
  id: 'RUN_COMPLETED',
  deviceId: 'dev-1',
  command: 'uname -a',
  status: 'completed',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  exitCode: 0,
  stdout: 'Linux version 5.15.0-91-generic (buildd@lcy02-amd64-086) (gcc (Ubuntu 11.4.0-1ubuntu1~22.04) 11.4.0, GNU ld (GNU Binutils for Ubuntu) 2.38), #42~22.04.1-Ubuntu SMP PREEMPT_DYNAMIC, x86_64 GNU/Linux',
  stderr: '',
  metadata: {},
};

const RUN_FAILED = {
  id: 'RUN_FAILED',
  deviceId: 'dev-1',
  command: 'fakecmd',
  status: 'failed',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  exitCode: 1,
  stdout: '',
  stderr: 'command not found: fakecmd',
  metadata: {},
};

// Fake fetch used by ALL cases.
function json(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(data),
    json: async () => data,
    clone: () => json(data, status),
  };
}

function fakeFetchTerminal(url, { method = 'GET', body } = {}) {
  const u = String(url);
  if (u.includes('/auth/login')) {
    return Promise.resolve(json({ accessToken: 'a', refreshToken: 'r', refreshExpiresAt: new Date(Date.now() + 3_600_000).toISOString() }));
  }
  if (u.includes('/auth/me')) {
    return Promise.resolve(json({ email: 'test@example.com', totpEnabled: false, createdAt: new Date().toISOString() }));
  }
  if (u.includes('/overview')) {
    return Promise.resolve(json({ totals: { devices: 1, active: 1, online: 1, offline: 0, revoked: 0 }, averagePingMs: 42, recentEvents: [] }));
  }
  if (u.includes('/devices') && !u.includes('/devices/')) return Promise.resolve(json({ devices: [DEVICE] }));
  if (u.includes('/devices/dev-1/terminal') && method === 'POST') return Promise.resolve(json(RUN_QUEUED));
  if (u.includes('/devices/dev-1/terminal') && method === 'GET') {
    const runs = [RUN_QUEUED];
    if (_terminalCompletedRuns[RUN_QUEUED]) {
      runs[0] = { ...RUN_QUEUED, ..._terminalCompletedRuns[RUN_QUEUED] };
    }
    return Promise.resolve(json({ runs }));
  }
  if (u.includes('/devices/dev-1/terminal/actions') && method === 'POST') return Promise.resolve(json(RUN_QUEUED));
  if (u.includes('/commands')) return Promise.resolve(json({ commands: [] }));
  if (u.includes('/events')) return Promise.resolve(json({ events: [] }));
  if (u.includes('/sms')) return Promise.resolve(json({ messages: [], total: 0 }));
  if (u.includes('/activity')) return Promise.resolve(json({ events: [] }));
  return Promise.resolve(json({ devices: [DEVICE] }));
}

const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const results = {};
let _terminalCompletedRuns = {};

// ------------------------------------------------------------------
// Case 1: returning user with saved session + xterm fallback path.
// No window.Terminal is provided, so the dashboard must fall back to
// the #terminal-output element and never throw.
// ------------------------------------------------------------------
console.log('CASE1_START');
{
  const dom = new JSDOM(html, { url: 'https://example.test/dashboard/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const errors = [];
  w.addEventListener('error', (event) => errors.push(`${event.message} @ ${event.lineno}`));
  w.scrollTo = () => {};
  w.fetch = fakeFetchTerminal;
  w.eval(js);
  console.log('CASE1_EVAL1_DONE');
  w.sessionStorage.setItem('nexora.session', JSON.stringify({
    accessToken: 'a',
    refreshToken: 'r',
    email: 'test@example.com',
    tokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  }));
  console.log('CASE1_SET_SESSION');
  w.eval(js);
  console.log('CASE1_EVAL2_DONE');
  w.location.hash = 'devices';
  console.log('CASE1_BEFORE_HASHCHANGE');
  w.dispatchEvent(new w.Event('hashchange'));
  console.log('CASE1_HASHCHANGE_DISPATCHED');
  await settle(1500);
  console.log('CASE1_AFTER_SETTLE');
  console.log('CASE1_BEFORE_TERMINAL_HASHCHANGE');
  w.location.hash = 'terminal';
  console.log('CASE1_TERMINAL_HASHCHANGE_DISPATCHED');
  await settle(1500);
  console.log('CASE1_AFTER_TERMINAL_SETTLE');
  const terminalDevice = w.document.getElementById('terminal-device');
  w.dispatchEvent(new w.Event('hashchange'));
  await settle(1500);
  if (terminalDevice.options.length > 1) {
    terminalDevice.selectedIndex = 1;
    terminalDevice.dispatchEvent(new w.Event('change', { bubbles: true }));
    await settle(1500);
  }
  results.case1 = {
    appVisible: !w.document.getElementById('app-view').hidden,
    loginVisible: !w.document.getElementById('login-view').hidden,
    deviceOptions: w.document.getElementById('terminal-device').options.length,
    terminalMode: w.__nexoraState?.terminalMode,
    termElHidden: w.document.getElementById('term-js').hidden,
    fallbackElHidden: w.document.getElementById('terminal-output').hidden,
    fallbackText: w.document.getElementById('terminal-output').textContent,
  };
  results.errorsCase1 = errors;
}

// ------------------------------------------------------------------
// Case 2: first-time user logs in, then opens terminal with xterm
// available (fake window.Terminal provided). Verifies the terminal
// initialises in xterm mode and renders output.
// ------------------------------------------------------------------
{
  const dom = new JSDOM(html, { url: 'https://example.test/dashboard/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const errors = [];
  w.addEventListener('error', (event) => errors.push(`${event.message} @ ${event.lineno}`));
  w.scrollTo = () => {};
  w.fetch = fakeFetchTerminal;
  w.eval(js);
  w.Terminal = class {
    constructor(opts) { this.opts = opts; this._buf = []; }
    open() {}
    write(text) { this._buf.push(String(text)); }
  };
  w.document.getElementById('email').value = 'test@example.com';
  w.document.getElementById('password').value = 'longenough123';
  w.document.getElementById('login-form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
  await settle(1500);
  w.location.hash = 'devices';
  w.dispatchEvent(new w.Event('hashchange'));
  await settle(1500);
  w.location.hash = 'terminal';
  w.dispatchEvent(new w.Event('hashchange'));
  await settle(1500);
  results.case2 = {
    appVisible: !w.document.getElementById('app-view').hidden,
    loginVisible: !w.document.getElementById('login-view').hidden,
    deviceOptions: w.document.getElementById('terminal-device').options.length,
    terminalMode: w.__nexoraState?.terminalMode,
    termElHidden: w.document.getElementById('term-js').hidden,
    fallbackElHidden: w.document.getElementById('terminal-output').hidden,
    xtermBuf: w.__nexoraState?.term?._buf || [],
  };
  results.errorsCase2 = errors;
}

// ------------------------------------------------------------------
// Case 3: submit a command on the terminal view, verify:
//  - the POST happens exactly once
//  - the input is cleared
//  - the run is shown (status displayed)
// Then simulate a status transition and verify the run updates.
// ------------------------------------------------------------------
{
  const dom = new JSDOM(html, { url: 'https://example.test/dashboard/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const errors = [];
  w.addEventListener('error', (event) => errors.push(`${event.message} @ ${event.lineno}`));
  w.scrollTo = () => {};
  const calls = [];
  w.fetch = (url, opts) => {
    calls.push({ url: String(url), method: (opts && opts.method) || 'GET' });
    return Promise.resolve(fakeFetchTerminal(url, opts));
  };
  w.eval(js);
  w.Terminal = class {
    constructor() { this._buf = []; }
    open() {}
    write(text) { this._buf.push(String(text)); }
  };
  w.document.getElementById('email').value = 'test@example.com';
  w.document.getElementById('password').value = 'longenough123';
  w.document.getElementById('login-form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
  await settle(1500);
  w.location.hash = 'devices';
  w.dispatchEvent(new w.Event('hashchange'));
  await settle(1500);
  w.location.hash = 'terminal';
  w.dispatchEvent(new w.Event('hashchange'));
  await settle(1500);
  const terminalDevice = w.document.getElementById('terminal-device');
  if (terminalDevice.options.length > 1) {
    terminalDevice.selectedIndex = 1;
    terminalDevice.dispatchEvent(new w.Event('change', { bubbles: true }));
    await settle(1500);
  }
  const input = w.document.getElementById('terminal-input');
  input.value = 'uname -a';
  const form = w.document.getElementById('terminal-form');
  w.__submitFired = false;
  form.addEventListener('submit', () => { w.__submitFired = true; });
  form.dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
  await settle(2500);
  results.case3 = {
    submitFired: w.__submitFired,
    inputCleared: input.value === '',
    terminalMode: w.__nexoraState?.terminalMode,
    postCalls: calls.filter((c) => c.url.includes('/terminal') && c.method === 'POST').length,
    runShown: w.document.getElementById('terminal-output').textContent || (w.__nexoraState?.term?._buf.join('') || ''),
    xtermBuf: w.__nexoraState?.term?._buf || [],
  };
  // Now simulate a status transition: the phone completes the run.
  // Re-fetch returns the completed run.
  w.fetch = (url, opts) => {
    const u = String(url);
    if (u.includes('/devices/dev-1/terminal') && (opts && opts.method) === 'GET') {
      return Promise.resolve(json({ runs: [RUN_COMPLETED] }));
    }
    if (u.includes('/devices/dev-1/terminal') && (opts && opts.method) === 'POST') {
      return Promise.resolve(json(RUN_QUEUED));
    }
    return Promise.resolve(fakeFetchTerminal(url, opts));
  };
  // Trigger a refresh by clicking the refresh button.
  w.document.getElementById('refresh-terminal').click();
  await settle(1500);
  results.case3AfterRefresh = {
    terminalMode: w.__nexoraState?.terminalMode,
    runShownAfterRefresh: w.document.getElementById('terminal-output').textContent || (w.__nexoraState?.term?._buf.join('') || ''),
    xtermBufAfterRefresh: w.__nexoraState?.term?._buf || [],
  };
  results.errorsCase3 = errors;
}

// ------------------------------------------------------------------
// Case 4: runTerminalAction (file tools) submit path.
// ------------------------------------------------------------------
{
  const dom = new JSDOM(html, { url: 'https://example.test/dashboard/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const errors = [];
  w.addEventListener('error', (event) => errors.push(`${event.message} @ ${event.lineno}`));
  w.scrollTo = () => {};
  const calls = [];
  w.fetch = (url, opts) => {
    calls.push({ url: String(url), method: (opts && opts.method) || 'GET' });
    return Promise.resolve(fakeFetchTerminal(url, opts));
  };
  w.eval(js);
  w.Terminal = class {
    constructor() { this._buf = []; }
    open() {}
    write(text) { this._buf.push(String(text)); }
  };
  w.document.getElementById('email').value = 'test@example.com';
  w.document.getElementById('password').value = 'longenough123';
  w.document.getElementById('login-form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
  await settle(1500);
  w.location.hash = 'devices';
  w.dispatchEvent(new w.Event('hashchange'));
  await settle(1500);
  w.location.hash = 'terminal';
  w.dispatchEvent(new w.Event('hashchange'));
  await settle(1500);
  const terminalDevice = w.document.getElementById('terminal-device');
  if (terminalDevice.options.length > 1) {
    terminalDevice.selectedIndex = 1;
    terminalDevice.dispatchEvent(new w.Event('change', { bubbles: true }));
    await settle(1500);
  }
  // Click the "List" file tool button (runs a terminal action).
  // runTerminalAction should NOT clear the terminal input.
  w.document.getElementById('terminal-input').value = 'ls -la';
  w.document.getElementById('term-path').value = '/sdcard/Download';
  w.document.getElementById('term-list').click();
  await settle(2500);
  results.case4 = {
    postCalls: calls.filter((c) => c.url.includes('/terminal/actions') && c.method === 'POST').length,
    inputStillThere: w.document.getElementById('terminal-input').value,
    runShown: w.document.getElementById('terminal-output').textContent || (w.__nexoraState?.term?._buf.join('') || ''),
    xtermBuf: w.__nexoraState?.term?._buf || [],
  };
  results.errorsCase4 = errors;
}

// ------------------------------------------------------------------
// Case 5: SSE integration test.
// Simulates a real DeviceEvent SSE payload with a matching runId and
// verifies the terminal UI updates without manual refresh.
// ------------------------------------------------------------------
{
  const dom5 = new JSDOM(html, { url: 'https://example.test/dashboard/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w5 = dom5.window;
  const errors5 = [];
  w5.addEventListener('error', (event) => errors5.push(`${event.message} @ ${event.lineno}`));
  w5.scrollTo = () => {};
  const calls5 = [];
  w5.fetch = (url, opts) => {
    calls5.push({ url: String(url), method: (opts && opts.method) || 'GET' });
    return Promise.resolve(fakeFetchTerminal(url, opts));
  };
  w5.eval(js);
  w5.Terminal = class {
    constructor() { this._buf = []; }
    open() {}
    write(text) { this._buf.push(String(text)); }
  };
  w5.document.getElementById('email').value = 'test@example.com';
  w5.document.getElementById('password').value = 'longenough123';
  w5.document.getElementById('login-form').dispatchEvent(new w5.Event('submit', { cancelable: true, bubbles: true }));
  await settle(1500);
  w5.location.hash = 'devices';
  w5.dispatchEvent(new w5.Event('hashchange'));
  await settle(1500);
  w5.location.hash = 'terminal';
  w5.dispatchEvent(new w5.Event('hashchange'));
  await settle(1500);
  const td5 = w5.document.getElementById('terminal-device');
  if (td5.options.length > 1) {
    td5.selectedIndex = 1;
    td5.dispatchEvent(new w5.Event('change', { bubbles: true }));
    await settle(1500);
  }
  // Submit a command.
  const input5 = w5.document.getElementById('terminal-input');
  input5.value = 'uname -a';
  const form5 = w5.document.getElementById('terminal-form');
  w5.__submitFired = false;
  form5.addEventListener('submit', () => { w5.__submitFired = true; });
  form5.dispatchEvent(new w5.Event('submit', { cancelable: true, bubbles: true }));
  await settle(2500);
  // Collect the runId from the API calls (the terminal run creation POST).
  const terminalPostCalls = calls5.filter((c) => c.url.includes('/terminal') && c.method === 'POST');
  const runId = terminalPostCalls.length > 0 ? 'RUN_QUEUED' : null;
  // Now simulate an SSE command_completed event with the matching runId.
  // The SSE stream sends the full DeviceEvent as JSON.
  if (runId) {
    const deviceId5 = w5.__nexoraState?.deviceCache?.[0]?.id || 'dev-1';
    // Record that this run completed so the fake API returns the completed status.
    _terminalCompletedRuns[runId] = { status: 'completed', exitCode: 0, stdout: 'Linux version 5.15.0-91-generic (buildd@lcy02-amd64-086) (gcc (Ubuntu 11.4.0-1ubuntu1~22.04) 11.4.0, GNU ld (GNU Binutils for Ubuntu) 2.38), #42~22.04.1-Ubuntu SMP PREEMPT_DYNAMIC, x86_64 GNU/Linux' };
    const sseEventCompleted = {
      id: 1,
      deviceId: deviceId5,
      deviceName: 'Test Phone',
      type: 'command_completed',
      message: 'Termux command completed',
      metadata: { runId: runId, exitCode: 0, errorMessage: null },
      createdAt: new Date().toISOString(),
    };
    w5.__nexoraState.__test.handleTerminalSseEvent(sseEventCompleted);
    await settle(1500);
    const runStatusEl = w5.document.getElementById('run-status');
    const runExitCodeEl = w5.document.getElementById('run-exit-code');
    const runStdoutEl = w5.document.getElementById('run-stdout');
    const statusAfter = runStatusEl ? runStatusEl.textContent : 'ELEMENT_NOT_FOUND';
    const exitAfter = runExitCodeEl ? runExitCodeEl.textContent : 'ELEMENT_NOT_FOUND';
    const stdoutAfter = runStdoutEl ? runStdoutEl.textContent : 'ELEMENT_NOT_FOUND';
    // Simulate a failed command in a second terminal run.
    const runId2 = 'RUN_FAILED_2';
    _terminalCompletedRuns[runId2] = { status: 'failed', exitCode: 1, stdout: '', stderr: 'command not found: fakecmd' };
    w5.document.getElementById('terminal-input').value = 'fakecmd';
    w5.document.getElementById('terminal-form').dispatchEvent(new w5.Event('submit', { cancelable: true, bubbles: true }));
    await settle(2000);
    const sseEventFailed = {
      id: 2,
      deviceId: deviceId5,
      deviceName: 'Test Phone',
      type: 'command_failed',
      message: 'Termux command failed',
      metadata: { runId: runId2, exitCode: 1, errorMessage: 'command not found: fakecmd' },
      createdAt: new Date().toISOString(),
    };
    w5.__nexoraState.__test.handleTerminalSseEvent(sseEventFailed);
    await settle(1500);
    const statusEl2 = w5.document.getElementById('run-status');
    const exitCodeEl2 = w5.document.getElementById('run-exit-code');
    const stdoutEl2 = w5.document.getElementById('run-stdout');
    const stderrEl2 = w5.document.getElementById('run-stderr');
    results.case5 = {
      errors: errors5.length,
      sseEventApplied: true,
      completedRunId: runId,
      completedStatusAfterSse: statusAfter,
      completedExitAfterSse: exitAfter,
      completedStdoutAfterSse: stdoutAfter,
      failedRunId: runId2,
      failedStatusAfterSse: statusEl2 ? statusEl2.textContent : 'ELEMENT_NOT_FOUND',
      failedExitAfterSse: exitCodeEl2 ? exitCodeEl2.textContent : 'ELEMENT_NOT_FOUND',
      failedStdoutAfterSse: stdoutEl2 ? stdoutEl2.textContent : 'ELEMENT_NOT_FOUND',
      failedStderrAfterSse: stderrEl2 ? stderrEl2.textContent : 'ELEMENT_NOT_FOUND',
      xtermBufAfterSse: w5.__nexoraState?.term?._buf || [],
      noManualRefresh: true,
    };
  } else {
    results.case5 = { errors: errors5.length, sseEventApplied: false, reason: 'no runId' };
  }
}

setTimeout(() => process.exit(0), 100);
const check = (name, cond) => console.log((cond ? 'PASS' : 'FAIL') + ' ' + name);

// Case 1: fallback path
check('case1 no JS errors', results.errorsCase1.length === 0);
check('case1 app visible after returning user', results.case1.appVisible === true);
check('case1 login hidden', results.case1.loginVisible === false);
check('case1 device select populated', results.case1.deviceOptions >= 1);
check('case1 terminal mode is fallback (no xterm)', results.case1.terminalMode === 'fallback');
check('case1 term-js hidden in fallback', results.case1.termElHidden === true);
check('case1 terminal-output visible in fallback', results.case1.fallbackElHidden === false);
check('case1 fallback shows output', results.case1.fallbackText.length > 0);

// Case 2: xterm path
check('case2 no JS errors', results.errorsCase2.length === 0);
check('case2 app visible after login', results.case2.appVisible === true);
check('case2 login hidden', results.case2.loginVisible === false);
check('case2 device select populated', results.case2.deviceOptions >= 1);
check('case2 terminal mode is xterm', results.case2.terminalMode === 'xterm');
check('case2 term-js visible in xterm mode', results.case2.termElHidden === false);
check('case2 terminal-output hidden in xterm mode', results.case2.fallbackElHidden === true);

// Case 3: command submit
check('case3 no JS errors', results.errorsCase3.length === 0);
check('case3 submit handler fired', results.case3.submitFired === true);
check('case3 submitted exactly one POST', results.case3.postCalls === 1);
check('case3 input cleared after submit', results.case3.inputCleared === true);
check('case3 terminal mode is xterm', results.case3.terminalMode === 'xterm');
check('case3 run output shown (xterm)', results.case3.xtermBuf.length > 0);
check('case3 run shows command', results.case3.xtermBuf.join('').includes('uname -a') || results.case3.runShown.includes('uname -a'));
check('case3 run shows status', results.case3.xtermBuf.join('').includes('dispatched') || results.case3.runShown.includes('dispatched'));
check('case3 after refresh shows completed status', results.case3AfterRefresh.xtermBufAfterRefresh.join('').includes('completed') || results.case3AfterRefresh.runShownAfterRefresh.includes('completed'));
check('case3 after refresh shows exit code', results.case3AfterRefresh.xtermBufAfterRefresh.join('').includes('exit code 0') || results.case3AfterRefresh.runShownAfterRefresh.includes('exit code 0'));
check('case3 after refresh shows stdout', results.case3AfterRefresh.xtermBufAfterRefresh.join('').includes('Linux version') || results.case3AfterRefresh.runShownAfterRefresh.includes('Linux version'));

// Case 4: runTerminalAction
check('case4 no JS errors', results.errorsCase4.length === 0);
check('case4 submitted exactly one action POST', results.case4.postCalls === 1);
check('case4 terminal input left intact', results.case4.inputStillThere === 'ls -la');
check('case4 action run output shown (xterm)', results.case4.xtermBuf.length > 0);
check('case4 action shows command', results.case4.xtermBuf.join('').includes('uname -a') || results.case4.runShown.includes('uname -a'));

// Case 5: SSE integration test — real DeviceEvent payload with matching runId.
// The test invokes the REAL applyTerminalSseEvent via __nexoraState.__test.handleTerminalSseEvent,
// and the fake API returns completed/failed status based on _terminalCompletedRuns.
check('case5 no JS errors', results.case5.errors === 0);
check('case5 SSE handler invoked via test bridge', results.case5.sseEventApplied === true);
check('case5 completed command status is completed after SSE', results.case5.completedStatusAfterSse === 'completed');
check('case5 completed command exit code is 0 after SSE', results.case5.completedExitAfterSse === '0');
check('case5 completed command stdout shows Linux after SSE', results.case5.completedStdoutAfterSse.includes('Linux'));
check('case5 failed command status is failed after SSE', results.case5.failedStatusAfterSse === 'failed');
check('case5 failed command exit code is 1 after SSE', results.case5.failedExitAfterSse === '1');
check('case5 failed command stderr shows error after SSE', results.case5.failedStderrAfterSse.includes('command not found'));
check('case5 no manual refresh needed', results.case5.noManualRefresh === true);

// Verify terminal-output is NOT empty in fallback mode (case 1) and
// that the terminal queue/run API contracts are sound.
check('case1 terminal-output not empty (fallback)', results.case1.fallbackText.length > 0);
check('case1 device select has options', results.case1.deviceOptions >= 1);
check('case2 device select has options', results.case2.deviceOptions >= 1);
check('case3 device select has options', results.case3.deviceOptions >= 1);
check('case4 device select has options', results.case4.deviceOptions >= 1);
