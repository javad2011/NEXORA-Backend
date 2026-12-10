'use strict';

const SESSION_KEY = 'nexora.session';
const state = {
  accessToken: null,
  refreshToken: null,
  email: null,
  tokenExpiresAt: null,
  pairingCode: null,
  deviceTokens: new Map(),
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

// One refresh at a time. Two parallel refreshes would present a used token, and the
// API treats that as reuse: it revokes the whole session.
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
  switchView(route === 'devices' ? 'devices' : 'overview');
}

function switchView(name) {
  for (const button of document.querySelectorAll('.tab')) {
    button.setAttribute('aria-current', button.dataset.view === name ? 'page' : 'false');
  }
  $('overview').hidden = name !== 'overview';
  $('devices').hidden = name !== 'devices';
  location.hash = name;
  if (name === 'overview') loadOverview(); else loadDevices();
}

function activityRow(label, value, tone) {
  const row = el('li', {}, el('span', { text: label }));
  row.append(tone === undefined
    ? el('b', { text: value })
    : el('span', { class: `pill ${tone}`, text: value }));
  return row;
}

async function loadOverview() {
  const list = $('service-status');
  list.replaceChildren(activityRow('Checking…', ''));
  try {
    const [health, ready, devices, me] = await Promise.all([
      fetch('/health').then((r) => r.json().catch(() => ({ status: `http ${r.status}` }))),
      fetch('/ready').then((r) => r.json().catch(() => ({ status: `http ${r.status}` }))),
      apiCall('/devices'),
      apiCall('/auth/me'),
    ]);
    state.email = me.email;
    $('account-email').textContent = me.email;
    saveSession();

    const active = devices.devices.filter((device) => device.status === 'active');
    $('stat-total').textContent = String(devices.devices.length);
    $('stat-active').textContent = String(active.length);
    $('stat-online').textContent = String(active.filter((device) => device.online).length);
    $('stat-revoked').textContent = String(devices.devices.filter((device) => device.status === 'revoked').length);

    list.replaceChildren(
      activityRow('API', health.status === 'ok' ? 'online' : String(health.status), health.status === 'ok' ? 'ok' : 'bad'),
      activityRow('Database', ready.checks?.database === 'ok' ? 'ok' : String(ready.checks?.database ?? 'unknown'), ready.checks?.database === 'ok' ? 'ok' : 'bad'),
      activityRow('Migrations', ready.checks?.migrations === 'ok' ? 'up to date' : String(ready.checks?.migrations ?? 'unknown'), ready.checks?.migrations === 'ok' ? 'ok' : 'warn'),
    );

    $('account-details').replaceChildren(
      activityRow('Email', me.email),
      activityRow('Two-factor', me.totpEnabled ? 'enabled' : 'not enabled', me.totpEnabled ? 'ok' : 'warn'),
      activityRow('Member since', fmt(me.createdAt)),
      activityRow('Session valid until', fmt(state.tokenExpiresAt)),
    );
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
  } catch (error) {
    container.replaceChildren(el('p', { class: 'empty', text: `Could not load devices: ${error.message}` }));
  }
}

function renderDevices() {
  const container = $('device-list');
  container.replaceChildren();
  if (deviceCache.length === 0) {
    container.append(el('p', { class: 'empty', text: 'No devices yet. Create a pairing code to add one.' }));
    return;
  }
  for (const device of deviceCache) container.append(renderDevice(device));
}

function renderDevice(device) {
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
    el('span', {}, 'Last seen ', el('b', { text: fmt(device.lastSeenAt) })),
    el('span', {}, 'Paired ', el('b', { text: fmt(device.pairedAt) })),
    el('span', {}, 'Revoked ', el('b', { text: fmt(device.revokedAt) })),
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

    const heartbeatButton = el('button', { class: 'btn', type: 'button', text: 'Send heartbeat' });
    const token = state.deviceTokens.get(device.id);
    heartbeatButton.disabled = !token;
    heartbeatButton.title = token ? 'Send a heartbeat for this device' : 'Pair a device here to keep its token in this session';
    heartbeatButton.addEventListener('click', async () => {
      heartbeatButton.disabled = true;
      try {
        const updated = await apiCall('/devices/heartbeat', { method: 'POST', headers: { 'x-device-token': token } });
        toast(`Heartbeat accepted. Device is ${updated.online ? 'online' : 'offline'}.`);
        await loadDevices();
      } catch (error) { toast(error.message, true); heartbeatButton.disabled = false; }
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

    actions.append(renameInput, renameButton, heartbeatButton, revokeButton);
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
    switchView(location.hash.replace('#', '') === 'devices' ? 'devices' : 'overview');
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
