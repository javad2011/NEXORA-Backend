'use strict';

const SESSION_KEY = 'nexora.session';
const state = {
  accessToken: null,
  refreshToken: null,
  email: null,
  tokenExpiresAt: null,
  pairingCode: null,
  deviceTokens: new Map(),
  sse: null,
  logDeviceFilter: '',
};

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) node.append(child);
  return node;
};
const fmt = (value) => (value ? new Date(value).toLocaleString() : '—');

let toastTimer = null;
function toast(message, bad = false) {
  const box = $('toast');
  box.textContent = message;
  box.classList.toggle('bad', bad);
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 4200);
}

function saveSession() {
  sessionStorage.setItem(SESSION_KEY, JSON.stringify({
    accessToken: state.accessToken,
    refreshToken: state.refreshToken,
    email: state.email,
    tokenExpiresAt: state.tokenExpiresAt ? state.tokenExpiresAt.toISOString() : null,
  }));
}

function clearSession() {
  sessionStorage.removeItem(SESSION_KEY);
  state.accessToken = null;
  state.refreshToken = null;
  state.email = null;
  state.tokenExpiresAt = null;
  state.deviceTokens.clear();
  stopLive();
}

async function apiCall(path, { method = 'GET', body, headers = {}, retry = true } = {}) {
  const response = await fetch('/api/v1' + path, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(state.accessToken ? { authorization: `Bearer ${state.accessToken}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (response.status === 401 && retry && state.refreshToken && !path.startsWith('/auth/login')) {
    if (await refreshSession()) return apiCall(path, { method, body, headers, retry: false });
  }
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
  if (!response.ok) {
    const error = new Error(payload?.error?.message || `Request failed (${response.status})`);
    error.status = response.status;
    error.code = payload?.error?.code;
    throw error;
  }
  return payload;
}

let refreshInFlight = null;
function refreshSession() {
  refreshInFlight ??= doRefreshSession().finally(() => { refreshInFlight = null; });
  return refreshInFlight;
}

async function doRefreshSession() {
  if (!state.refreshToken) return false;
  const response = await fetch('/api/v1/auth/refresh', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refreshToken: state.refreshToken }),
  });
  if (!response.ok) { clearSession(); showLogin('Session expired. Sign in again.'); return false; }
  const tokens = await response.json();
  state.accessToken = tokens.accessToken;
  state.refreshToken = tokens.refreshToken;
  state.tokenExpiresAt = new Date(tokens.refreshExpiresAt);
  saveSession();
  return true;
}

function showLogin(message) {
  $('login-view').hidden = false;
  $('app-view').hidden = true;
  const box = $('login-error');
  if (message) { box.textContent = message; box.hidden = false; } else { box.hidden = true; }
}

function showApp() {
  $('login-view').hidden = true;
  $('app-view').hidden = false;
  $('account-email').textContent = state.email ?? '';
  const route = location.hash.replace('#', '') || 'overview';
  switchView(['overview','devices','live','logs','terminal','connection','sim','security'].includes(route) ? route : 'overview');
  startLive();
}

function switchView(name) {
  for (const button of document.querySelectorAll('.tab')) {
    button.setAttribute('aria-current', button.dataset.view === name ? 'page' : 'false');
  }
  for (const id of ['overview','devices','live','logs','terminal','connection','sim','security']) {
    const node = $(id);
    if (node) node.hidden = name !== id;
  }
  location.hash = name;
  if (name === 'overview') loadOverview();
  else if (name === 'devices') loadDevices();
  else if (name === 'live') renderLiveStatus();
  else if (name === 'logs') loadLogs();
  else if (name === 'terminal') loadTerminal();
  else if (name === 'connection') loadConnection();
  else if (name === 'sim') loadSim();
  else if (name === 'security') loadSecurity();
}

function activityRow(label, value, tone) {
  const row = el('li', {}, el('span', { text: label }));
  row.append(tone === undefined
    ? el('b', { text: value })
    : el('span', { class: `pill ${tone}`, text: value }));
  return row;
}

function eventRow(event) {
  const item = el('li', {});
  item.append(el('b', { text: fmt(event.createdAt) + ' ' }), el('span', { text: `[${event.type}] ${event.deviceName}: ${event.message}` }));
  return item;
}

async function loadOverview() {
  const list = $('service-status');
  list.replaceChildren(activityRow('Checking…', ''));
  try {
    const [health, ready, overview] = await Promise.all([
      fetch('/health').then((r) => r.json().catch(() => ({ status: `http ${r.status}` }))),
      fetch('/ready').then((r) => r.json().catch(() => ({ status: `http ${r.status}` }))),
      apiCall('/overview'),
    ]);
    const me = await apiCall('/auth/me');
    state.email = me.email;
    $('account-email').textContent = me.email;
    saveSession();

    $('stat-total').textContent = String(overview.totals.devices);
    $('stat-active').textContent = String(overview.totals.active);
    $('stat-online').textContent = String(overview.totals.online);
    $('stat-offline').textContent = String(overview.totals.offline);
    $('stat-revoked').textContent = String(overview.totals.revoked);
    $('stat-ping').textContent = overview.averagePingMs === null ? '—' : String(overview.averagePingMs);

    list.replaceChildren(
      activityRow('API', health.status === 'ok' ? 'online' : String(health.status), health.status === 'ok' ? 'ok' : 'bad'),
      activityRow('Database', ready.checks?.database === 'ok' ? 'ok' : String(ready.checks?.database ?? 'unknown'), ready.checks?.database === 'ok' ? 'ok' : 'bad'),
      activityRow('Migrations', ready.checks?.migrations === 'ok' ? 'up to date' : String(ready.checks?.migrations ?? 'unknown'), ready.checks?.migrations === 'ok' ? 'ok' : 'warn'),
    );

    const recent = $('recent-activity');
    recent.replaceChildren();
    if (overview.recentEvents.length === 0) recent.append(el('li', { class: 'muted', text: 'No activity yet.' }));
    else for (const event of overview.recentEvents) recent.append(eventRow(event));
  } catch (error) {
    list.replaceChildren(activityRow('Could not load status', error.message, 'bad'));
    toast(error.message, true);
  }
}

let deviceCache = [];
async function loadDevices() {
  const container = $('device-list');
  try {
    const data = await apiCall('/devices');
    deviceCache = data.devices;
    renderDevices();
    populateDeviceFilter();
    populateDeviceSelect('terminal-device');
    populateDeviceSelect('conn-device');
    populateDeviceSelect('sim-device');
  } catch (error) {
    container.replaceChildren(el('p', { class: 'empty', text: `Could not load devices: ${error.message}` }));
  }
}

function populateDeviceFilter() {
  const select = $('log-device');
  if (!select) return;
  const current = select.value;
  select.replaceChildren(el('option', { value: '', text: 'All devices' }));
  for (const device of deviceCache) select.append(el('option', { value: device.id, text: device.name }));
  select.value = current;
}

function renderDevices() {
  const container = $('device-list');
  container.replaceChildren();
  if (deviceCache.length === 0) {
    container.append(el('p', { class: 'empty', text: 'No devices yet. Create a pairing code to add one.' }));
    return;
  }
  for (const device of deviceCache) container.append(renderDevice(device));
  // security section mirror
  const sec = $('security-devices');
  if (sec) {
    sec.replaceChildren();
    for (const device of deviceCache) sec.append(renderDevice(device, true));
  }
}

function renderDevice(device, compact = false) {
  const card = el('article', { class: 'device' });
  const title = el('div', { class: 'device-title' },
    el('h3', { text: device.name }),
    el('span', { class: `pill ${device.status === 'active' ? 'ok' : 'bad'}`, text: device.status }),
    device.status === 'active'
      ? el('span', { class: `pill ${device.online ? 'ok' : 'warn'}`, text: device.online ? 'online' : 'offline' })
      : '',
  );
  card.append(el('div', { class: 'device-head' },
    title,
    el('span', { class: 'muted small', text: `${device.platform} · ${device.deviceUid}` }),
  ));
  card.append(el('div', { class: 'device-meta' },
    el('span', {}, 'Manufacturer ', el('b', { text: device.manufacturer || '—' })),
    el('span', {}, 'Model ', el('b', { text: device.model || '—' })),
    el('span', {}, 'Android ', el('b', { text: device.osVersion || '—' })),
    el('span', {}, 'App ', el('b', { text: device.appVersion || '—' })),
    el('span', {}, 'Battery ', el('b', { text: device.batteryLevel === null ? '—' : `${device.batteryLevel}% ${device.charging ? '(charging)' : ''}` })),
    el('span', {}, 'Network ', el('b', { text: device.networkAvailable === null ? '—' : (device.networkAvailable ? 'available' : 'offline') })),
    el('span', {}, 'Network type ', el('b', { text: device.networkType || '—' })),
    el('span', {}, 'Ping ', el('b', { text: device.pingMs === null ? '—' : `${device.pingMs} ms` })),
    el('span', {}, 'Last successful connection ', el('b', { text: fmt(device.lastSeenAt) })),
    el('span', {}, 'Last sync ', el('b', { text: fmt(device.lastSeenAt) })),
    el('span', {}, 'Reconnection attempts ', el('b', { text: String(device.reconnectionAttempts ?? 0) })),
    el('span', {}, 'Paired ', el('b', { text: fmt(device.pairedAt) })),
  ));

  const actions = el('div', { class: 'device-actions' });
  if (device.status === 'active') {
    const renameInput = el('input', { class: 'rename-input', maxlength: '64', value: device.name, 'aria-label': 'New device name' });
    const renameButton = el('button', { class: 'btn', type: 'button', text: 'Rename' });
    renameButton.addEventListener('click', async () => {
      const name = renameInput.value.trim();
      if (!name) return toast('Enter a name first.', true);
      renameButton.disabled = true;
      try {
        await apiCall(`/devices/${device.id}`, { method: 'PATCH', body: { name } });
        toast('Device renamed.');
        await loadDevices();
      } catch (error) { toast(error.message, true); renameButton.disabled = false; }
    });

    const revokeButton = el('button', { class: 'btn danger', type: 'button', text: 'Revoke' });
    revokeButton.addEventListener('click', async () => {
      if (!confirm(`Revoke "${device.name}"? Its token stops working immediately.`)) return;
      revokeButton.disabled = true;
      try {
        await apiCall(`/devices/${device.id}`, { method: 'DELETE' });
        state.deviceTokens.delete(device.id);
        toast('Device revoked.');
        await loadDevices();
      } catch (error) { toast(error.message, true); revokeButton.disabled = false; }
    });
    actions.append(renameInput, renameButton, revokeButton);
  }
  card.append(actions);
  return card;
}

function wireLogin() {
  $('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('login-button');
    const errorBox = $('login-error');
    errorBox.hidden = true;
    button.disabled = true;
    button.textContent = 'Signing in…';
    try {
      const tokens = await apiCall('/auth/login', {
        method: 'POST',
        body: { email: $('email').value.trim(), password: $('password').value },
        retry: false,
      });
      state.accessToken = tokens.accessToken;
      state.refreshToken = tokens.refreshToken;
      state.tokenExpiresAt = new Date(tokens.refreshExpiresAt);
      const me = await apiCall('/auth/me');
      state.email = me.email;
      saveSession();
      $('password').value = '';
      showApp();
      toast(`Signed in as ${me.email}`);
    } catch (error) {
      errorBox.textContent = error.status === 401 ? 'Email or password is incorrect.' : error.message;
      errorBox.hidden = false;
    } finally {
      button.disabled = false;
      button.textContent = 'Sign in';
    }
  });
}

function wireApp() {
  $('logout-button').addEventListener('click', async () => {
    const token = state.refreshToken;
    try { if (token) await apiCall('/auth/logout', { method: 'POST', body: { refreshToken: token }, retry: false }); } catch { /* ignore */ }
    clearSession();
    showLogin();
    toast('Signed out.');
  });

  for (const tab of document.querySelectorAll('.tab')) {
    tab.addEventListener('click', () => switchView(tab.dataset.view));
  }
  window.addEventListener('hashchange', () => {
    if ($('app-view').hidden) return;
    const allowed = ['overview','devices','live','logs','terminal','connection','sim','security'];
    const route = location.hash.replace('#', '');
    switchView(allowed.includes(route) ? route : 'overview');
  });

  $('password-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await apiCall('/auth/password', {
        method: 'POST',
        body: { currentPassword: $('current-password').value, newPassword: $('new-password').value },
        retry: false,
      });
      $('password-form').reset();
      clearSession();
      showLogin('Password changed. Sign in again with the new password.');
    } catch (error) {
      toast(error.message, true);
    } finally {
      button.disabled = false;
    }
  });

  $('refresh-overview').addEventListener('click', loadOverview);
  $('refresh-devices').addEventListener('click', loadDevices);
  $('refresh-logs').addEventListener('click', loadLogs);
  $('log-type').addEventListener('change', loadLogs);

  $('refresh-terminal').addEventListener('click', loadTerminal);
  $('terminal-device').addEventListener('change', loadTerminal);
  $('terminal-run').addEventListener('click', async () => {
    const deviceId = $('terminal-device').value;
    const type = $('terminal-command').value;
    if (!deviceId) return toast('Select a device first.', true);
    await queueCommand(deviceId, type);
  });

  $('refresh-connection').addEventListener('click', loadConnection);
  $('conn-device').addEventListener('change', loadConnection);
  const bindConn = (id, type) => {
    const btn = $(id);
    if (!btn) return;
    btn.addEventListener('click', async () => {
      const deviceId = $('conn-device').value;
      if (!deviceId) return toast('Select a device first.', true);
      await queueCommand(deviceId, type);
    });
  };
  bindConn('conn-start', 'request_service_start');
  bindConn('conn-stop', 'request_service_stop');
  bindConn('conn-recover', 'request_connection_recovery');
  bindConn('conn-refresh', 'refresh_status');

  $('refresh-sim').addEventListener('click', loadSim);
  $('sim-device').addEventListener('change', loadSim);
  $('log-device').addEventListener('change', () => { state.logDeviceFilter = $('log-device').value; loadLogs(); });

  $('create-pairing').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const pairing = await apiCall('/devices/pairings', { method: 'POST' });
      state.pairingCode = pairing.code;
      $('pairing-code').textContent = pairing.code;
      $('pair-code').value = pairing.code;
      $('pair-form').hidden = false;
      toast(`Pairing code created. It expires in ${Math.round(pairing.expiresInSeconds / 60)} minutes.`);
    } catch (error) {
      toast(error.message, true);
    } finally {
      button.disabled = false;
    }
  });

  $('pair-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const result = await apiCall('/devices/pair', {
        method: 'POST',
        body: {
          pairingCode: $('pair-code').value.trim(),
          deviceUid: $('pair-uid').value.trim(),
          name: $('pair-name').value.trim(),
          platform: $('pair-platform').value,
        },
      });
      state.deviceTokens.set(result.device.id, result.deviceToken);
      const note = $('pair-result');
      note.textContent = `Paired "${result.device.name}". The device token is only shown once: ${result.deviceToken}`;
      note.hidden = false;
      $('pair-form').hidden = true;
      $('pairing-code').textContent = '';
      await loadDevices();
      toast('Device paired.');
    } catch (error) {
      toast(error.message, true);
    } finally {
      button.disabled = false;
    }
  });
}

async function loadLogs() {
  const type = $('log-type').value;
  const deviceId = $('log-device').value;
  const params = new URLSearchParams();
  params.set('limit', '100');
  if (type) params.set('type', type);
  if (deviceId) params.set('deviceId', deviceId);
  try {
    const data = await apiCall('/activity?' + params.toString());
    const list = $('log-list');
    list.replaceChildren();
    if (data.events.length === 0) list.append(el('li', { class: 'muted', text: 'No events.' }));
    else for (const event of data.events) list.append(eventRow(event));
  } catch (error) {
    toast(error.message, true);
  }
}

function prependLive(event) {
  const list = $('live-feed');
  const item = eventRow(event);
  list.insertBefore(item, list.firstChild);
  while (list.children.length > 50) list.removeChild(list.lastChild);
}

function renderLiveStatus() {
  const status = $('live-status');
  status.textContent = state.sse ? 'connected' : 'disconnected';
  status.className = `pill ${state.sse ? 'ok' : 'warn'}`;
}

function startLive() {
  if (state.sse) return;
  const controller = new AbortController();
  state.sseController = controller;
  fetch('/api/v1/stream', {
    headers: { authorization: `Bearer ${state.accessToken}` },
    signal: controller.signal,
  }).then(async (response) => {
    if (!response.ok || !response.body) throw new Error('stream failed');
    state.sse = true;
    renderLiveStatus();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split('\n\n');
      buffer = chunks.pop();
      for (const chunk of chunks) {
        const lines = chunk.split('\n');
        let eventName = 'message';
        let data = '';
        for (const line of lines) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        if (eventName === 'device-event' && data) {
          try {
            const event = JSON.parse(data);
            prependLive(event);
            loadOverview();
          } catch { /* ignore */ }
        }
      }
    }
  }).catch(() => {
    state.sse = false;
    renderLiveStatus();
  });
}

function stopLive() {
  if (state.sseController) state.sseController.abort();
  state.sseController = null;
  state.sse = false;
}

async function loadSecurity() {
  try {
    const me = await apiCall('/auth/me');
    const details = $('account-details');
    details.replaceChildren(
      activityRow('Email', me.email),
      activityRow('Two-factor', me.totpEnabled ? 'enabled' : 'not enabled', me.totpEnabled ? 'ok' : 'warn'),
      activityRow('Member since', fmt(me.createdAt)),
      activityRow('Session valid until', fmt(state.tokenExpiresAt)),
    );
  } catch (error) {
    toast(error.message, true);
  }
  await loadDevices();
}

function populateDeviceSelect(selectId) {
  const select = $(selectId);
  if (!select) return;
  const current = select.value;
  select.replaceChildren(el('option', { value: '', text: 'Select a device' }));
  for (const device of deviceCache) select.append(el('option', { value: device.id, text: device.name }));
  select.value = current;
}

async function loadTerminal() {
  populateDeviceSelect('terminal-device');
  const deviceId = $('terminal-device').value;
  if (!deviceId) {
    $('terminal-status').textContent = 'Select a device to view status and events.';
    $('terminal-commands').replaceChildren();
    $('terminal-events').replaceChildren();
    return;
  }
  const device = deviceCache.find((d) => d.id === deviceId);
  if (device) {
    $('terminal-status').textContent = `${device.name} — ${device.online ? 'online' : 'offline'} · battery ${device.batteryLevel ?? '—'}% · ${device.networkAvailable === null ? '—' : (device.networkAvailable ? 'network available' : 'no network')} · ping ${device.pingMs ?? '—'} ms`;
  }
  try {
    const [commands, events] = await Promise.all([
      apiCall(`/devices/${deviceId}/commands?limit=50`),
      apiCall(`/devices/${deviceId}/events?limit=50`),
    ]);
    const cmdList = $('terminal-commands');
    cmdList.replaceChildren();
    if (commands.commands.length === 0) cmdList.append(el('li', { class: 'muted', text: 'No commands yet.' }));
    else for (const c of commands.commands) cmdList.append(el('li', {}, el('b', { text: fmt(c.createdAt) + ' ' }), el('span', { text: `[${c.type}] ${c.status}${c.errorMessage ? ' — ' + c.errorMessage : ''}${c.result ? ' ' + JSON.stringify(c.result) : ''}` })));
    const evList = $('terminal-events');
    evList.replaceChildren();
    if (events.events.length === 0) evList.append(el('li', { class: 'muted', text: 'No events.' }));
    else for (const e of events.events) evList.append(eventRow(e));
  } catch (error) { toast(error.message, true); }
}

async function loadConnection() {
  populateDeviceSelect('conn-device');
  const deviceId = $('conn-device').value;
  if (!deviceId) {
    $('conn-status').textContent = 'Select a device.';
    $('conn-pending').replaceChildren();
    $('conn-results').replaceChildren();
    return;
  }
  const device = deviceCache.find((d) => d.id === deviceId);
  if (device) {
    $('conn-status').textContent = `${device.name} — ${device.online ? 'online' : 'offline'} · last heartbeat ${fmt(device.lastSeenAt)}`;
  }
  try {
    const data = await apiCall(`/devices/${deviceId}/commands?limit=50`);
    const pending = data.commands.filter((c) => c.status === 'pending' || c.status === 'dispatched');
    const done = data.commands.filter((c) => c.status === 'completed' || c.status === 'failed' || c.status === 'cancelled');
    const pList = $('conn-pending');
    pList.replaceChildren();
    if (pending.length === 0) pList.append(el('li', { class: 'muted', text: 'No pending commands.' }));
    else for (const c of pending) pList.append(el('li', {}, el('b', { text: fmt(c.createdAt) + ' ' }), el('span', { text: `[${c.type}] ${c.status}` })));
    const rList = $('conn-results');
    rList.replaceChildren();
    if (done.length === 0) rList.append(el('li', { class: 'muted', text: 'No results yet.' }));
    else for (const c of done.slice(0, 20)) rList.append(el('li', {}, el('b', { text: fmt(c.completedAt || c.createdAt) + ' ' }), el('span', { text: `[${c.type}] ${c.status}${c.errorMessage ? ' — ' + c.errorMessage : ''}` })));
  } catch (error) { toast(error.message, true); }
}

async function queueCommand(deviceId, type) {
  try {
    await apiCall(`/devices/${deviceId}/commands`, { method: 'POST', body: { type } });
    toast('Command queued.');
    await loadDevices();
    await loadTerminal();
    await loadConnection();
  } catch (error) { toast(error.message, true); }
}

async function loadSim() {
  populateDeviceSelect('sim-device');
  const deviceId = $('sim-device').value;
  const container = $('sim-info');
  if (!deviceId) { container.replaceChildren(); return; }
  const device = deviceCache.find((d) => d.id === deviceId);
  container.replaceChildren();
  if (!device) return;
  const info = device.simInfo || {};
  const slots = Array.isArray(info.slots) ? info.slots : [];
  if (slots.length === 0) {
    container.append(el('li', { class: 'muted', text: 'No SIM information reported yet. Request "Get SIM info" from the device.' }));
  } else {
    for (const slot of slots) {
      container.append(el('li', {}, el('b', { text: `Slot ${slot.slot ?? '?'}: ` }), el('span', { text: `${slot.available ? 'available' : 'not available'} · carrier ${slot.carrier || '—'} · ${slot.registered ? 'registered' : 'not registered'} · signal ${slot.signal ?? '—'}` })));
    }
  }
  // allow requesting sim info
}

async function boot() {
  wireLogin();
  wireApp();
  try {
    const stored = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
    if (stored?.accessToken && stored?.refreshToken) {
      state.accessToken = stored.accessToken;
      state.refreshToken = stored.refreshToken;
      state.email = stored.email ?? null;
      state.tokenExpiresAt = stored.tokenExpiresAt ? new Date(stored.tokenExpiresAt) : null;
      const me = await apiCall('/auth/me');
      state.email = me.email;
      showApp();
      return;
    }
  } catch { clearSession(); }
  showLogin();
}

boot();
