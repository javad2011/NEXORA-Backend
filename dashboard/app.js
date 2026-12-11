'use strict';

const SESSION_KEY = 'nexora.session';
const VIEWS = ['overview', 'devices', 'live', 'terminal', 'connection', 'sim', 'sms', 'security', 'settings'];
const MOBILE_VIEWS = ['overview', 'devices', 'terminal', 'live'];
const state = {
  accessToken: null,
  refreshToken: null,
  email: null,
  tokenExpiresAt: null,
  pairingCode: null,
  sse: null,
  sseReconnectTimer: null,
  sseReconnectAttempts: 0,
  activeView: 'overview',
  pollTimer: null,
  term: null,
  terminalMode: 'xterm',
};

const terminalRunCache = new Map();

const $ = (id) => document.getElementById(id);
const warnMissing = (id) => { console.warn(`NEXORA: missing element #${id}`); };

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) node.append(child);
  return node;
};
const fmt = (value) => (value ? new Date(value).toLocaleString() : '—');
const yesNo = (value) => (value === null || value === undefined ? '—' : value ? 'yes' : 'no');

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
  stopLive();
  stopPolling();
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
  switchView(VIEWS.includes(route) ? route : 'overview');
  startLive();
}

function switchView(name) {
  state.activeView = name;
  for (const button of document.querySelectorAll('.tab, .mobile-nav-item[data-view], .more-item[data-view]')) {
    button.setAttribute('aria-current', button.dataset.view === name ? 'page' : 'false');
  }
  const moreButton = $('more-nav');
  if (moreButton) moreButton.setAttribute('aria-expanded', MOBILE_VIEWS.includes(name) ? 'false' : 'true');
  closeMore();
  for (const id of VIEWS) {
    const node = $(id);
    if (node) node.hidden = name !== id;
  }
  if (location.hash !== '#' + name) location.hash = name;
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (name === 'overview') loadOverview();
  else if (name === 'devices') { loadDevices().then(() => { loadControl(); loadSms(); }); }
  else if (name === 'terminal') { loadTerminal(); updateTerminalConnectionIndicator(); }
  else if (name === 'live') renderLiveStatus();
  else if (name === 'settings') loadLogs();
  else if (name === 'connection') loadConnection();
  else if (name === 'sim') loadSim();
  else if (name === 'sms') loadSms();
  else if (name === 'device-status') loadDeviceStatus();
  else if (name === 'security') loadSecurity();
  schedulePolling(name);
}

function schedulePolling(view) {
  stopPolling();
  if (!['devices', 'terminal', 'connection', 'sms', 'device-status'].includes(view)) return;
  state.pollTimer = setInterval(() => {
    if ($('app-view').hidden) return;
    if (view === 'devices') { loadControl(true); loadSms(true); }
    else if (view === 'terminal') loadTerminal(true);
    else if (view === 'connection') loadConnection(true);
    else if (view === 'sms') loadSms(true);
    else if (view === 'device-status') loadDeviceStatus(true);
  }, 5000);
}

function stopPolling() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = null;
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

function statusPillLabel(status) {
  return status === 'dispatched' ? 'delivered' : status;
}

function statusPill(status) {
  const tone = status === 'completed' ? 'ok' : status === 'failed' || status === 'cancelled' ? 'bad' : 'warn';
  const label = statusPillLabel(status);
  return el('span', { class: `pill ${tone}`, text: label });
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
    await refreshDeviceCache();
    renderDevices();
    populateDeviceFilter();
    populateDeviceSelect('control-device');
    populateDeviceSelect('terminal-device', { roleFilter: 'primary_host' });
    populateDeviceSelect('sms-device');
    populateDeviceSelect('conn-device');
    populateDeviceSelect('sim-device');
  } catch (error) {
    container.replaceChildren(el('p', { class: 'empty', text: `Could not load devices: ${error.message}` }));
  }
}

async function refreshDeviceCache() {
  const data = await apiCall('/devices');
  deviceCache = data.devices;
  return deviceCache;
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
  const sec = $('security-devices');
  if (sec) {
    sec.replaceChildren();
    for (const device of deviceCache) sec.append(renderDevice(device, true));
  }
}

function renderDevice(device, compact = false) {
  const card = el('article', { class: 'device' });
  const roleLabel = device.role === 'primary_host' ? 'Execution device' : device.role === 'controller' ? 'Controller' : 'Managed device';
  const roleClass = device.role === 'primary_host' ? 'ok' : device.role === 'controller' ? 'warn' : 'muted';
  const title = el('div', { class: 'device-title' },
    el('h3', { text: device.name }),
    el('span', { class: `pill ${device.status === 'active' ? 'ok' : 'bad'}`, text: device.status }),
    device.status === 'active'
      ? el('span', { class: `pill ${device.online ? 'ok' : 'warn'}`, text: device.online ? 'online' : 'offline' })
      : '',
    el('span', { class: `pill ${roleClass}`, text: roleLabel }),
  );
  card.append(el('div', { class: 'device-head' },
    title,
    el('span', { class: 'muted small', text: `${device.platform} · device UID: ${device.deviceUid}` }),
  ));
  const copyIdButton = document.createElement('button');
  copyIdButton.type = 'button';
  copyIdButton.className = 'btn compact';
  copyIdButton.textContent = 'Copy Device ID';
  copyIdButton.style.marginLeft = '8px';
  copyIdButton.addEventListener('click', async () => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(device.id);
      } else {
        const ta = document.createElement('textarea');
        ta.value = device.id;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.append(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      toast('Device ID copied.');
      copyIdButton.textContent = 'Copied';
      setTimeout(() => { copyIdButton.textContent = 'Copy Device ID'; }, 2000);
    } catch (error) {
      toast(`Copy failed: ${error.message}`, true);
    }
  });

  card.append(el('div', { class: 'device-meta' },
    el('span', {}, 'Device ID (database) ', el('code', { class: 'code', text: device.id }), copyIdButton),
    el('span', {}, 'Device UID (app) ', el('b', { text: device.deviceUid || '—' })),
    el('span', {}, 'Manufacturer ', el('b', { text: device.manufacturer || '—' })),
    el('span', {}, 'Model ', el('b', { text: device.model || '—' })),
    el('span', {}, 'Android ', el('b', { text: device.osVersion || '—' })),
    el('span', {}, 'App ', el('b', { text: device.appVersion || '—' })),
    el('span', {}, 'Battery ', el('b', { text: device.batteryLevel === null ? '—' : `${device.batteryLevel}% ${device.charging ? '(charging)' : ''}` })),
    el('span', {}, 'Network ', el('b', { text: device.networkAvailable === null ? '—' : (device.networkAvailable ? 'available' : 'offline') })),
    el('span', {}, 'Network type ', el('b', { text: device.networkType || '—' })),
    el('span', {}, 'Ping ', el('b', { text: device.pingMs === null ? '—' : `${device.pingMs} ms` })),
    el('span', {}, 'Termux ', el('b', { text: device.termuxBridgeReady ? 'ready' : device.termuxInstalled ? 'installed' : 'not found' })),
    el('span', {}, 'SMS sync ', el('b', { text: device.smsEnabled ? 'on' : 'off' })),
    el('span', {}, 'Last successful connection ', el('b', { text: fmt(device.lastSeenAt) })),
    el('span', {}, 'Reconnection attempts ', el('b', { text: String(device.reconnectionAttempts ?? 0) })),
    el('span', {}, 'Paired ', el('b', { text: fmt(device.pairedAt) })),
  ));
  if (compact) return card;

  const actions = el('div', { class: 'device-actions' });
  if (device.status === 'active') {
    const renameInput = el('input', { class: 'rename-input', maxlength: '64', value: device.name, 'aria-label': 'New device name' });
    const renameButton = el('button', { class: 'btn compact', type: 'button', text: 'Rename' });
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
        toast('Device revoked.');
        await loadDevices();
      } catch (error) { toast(error.message, true); revokeButton.disabled = false; }
    });
    if (device.role !== 'primary_host') {
      const promoteButton = el('button', { class: 'btn compact', type: 'button', text: 'Set as execution device' });
      promoteButton.addEventListener('click', async () => {
        if (!confirm(`Make "${device.name}" the execution device? The previous execution device becomes a managed device.`)) return;
        promoteButton.disabled = true;
        try {
          await apiCall(`/devices/${device.id}/role`, { method: 'PATCH', body: { role: 'primary_host' } });
          toast('Execution device updated.');
          await loadDevices();
        } catch (error) { toast(error.message, true); promoteButton.disabled = false; }
      });
      actions.append(promoteButton);
    }
    if (device.role !== 'controller') {
      const controllerButton = el('button', { class: 'btn compact', type: 'button', text: 'Set as controller' });
      controllerButton.addEventListener('click', async () => {
        if (!confirm(`Make "${device.name}" the controller? The previous controller becomes a managed device.`)) return;
        controllerButton.disabled = true;
        try {
          await apiCall(`/devices/${device.id}/role`, { method: 'PATCH', body: { role: 'controller' } });
          toast('Controller updated.');
          await loadDevices();
        } catch (error) { toast(error.message, true); controllerButton.disabled = false; }
      });
      actions.append(controllerButton);
    }
    if (device.role === 'controller') {
      const executorSelect = el('select', { class: 'rename-input', 'aria-label': 'Paired execution device' });
      const noneOption = el('option', { value: '', text: 'No explicit executor (auto)' });
      executorSelect.append(noneOption);
      const primaryDevices = deviceCache.filter((d) => d.role === 'primary_host');
      for (const exec of primaryDevices) {
        const opt = el('option', { value: exec.id, text: exec.name });
        if (device.pairedExecutorId === exec.id) opt.selected = true;
        executorSelect.append(opt);
      }
      if (!device.pairedExecutorId) noneOption.selected = true;
      const pairButton = el('button', { class: 'btn compact', type: 'button', text: 'Save pairing' });
      pairButton.addEventListener('click', async () => {
        const value = executorSelect.value || null;
        pairButton.disabled = true;
        try {
          await apiCall(`/devices/${device.id}/paired-executor`, { method: 'PATCH', body: { executorDeviceId: value } });
          toast('Executor pairing saved.');
          await loadDevices();
        } catch (error) { toast(error.message, true); pairButton.disabled = false; }
      });
      actions.append(executorSelect, pairButton);
    }
    actions.append(renameInput, renameButton, revokeButton);
  }
  card.append(actions);
  return card;
}

function selectedDevice(selectId) {
  const id = $(selectId)?.value;
  if (!id) return null;
  return deviceCache.find((device) => device.id === id) ?? null;
}

// ---- Control -----------------------------------------------------------------

async function loadControl(quiet = false) {
  populateDeviceSelect('control-device');
  const device = selectedDevice('control-device');
  if (!device) {
    $('control-summary').textContent = 'Select a device.';
    return;
  }
  if (!quiet) {
    try { await refreshDeviceCache(); } catch { /* keep the cached data */ }
  }
  const fresh = deviceCache.find((item) => item.id === device.id) ?? device;
  $('control-summary').textContent = `${fresh.name} — ${fresh.online ? 'online' : 'offline'} · last heartbeat ${fmt(fresh.lastSeenAt)} · service ${yesNo(fresh.serviceRunning)}`;
  $('control-battery').replaceChildren(
    activityRow('Battery level', fresh.batteryLevel === null ? '—' : `${fresh.batteryLevel}%`),
    activityRow('Charging', yesNo(fresh.charging)),
    activityRow('Android version', fresh.osVersion || '—'),
    activityRow('Manufacturer / model', `${fresh.manufacturer || '—'} / ${fresh.model || '—'}`),
    activityRow('Background service', fresh.serviceRunning === null ? '—' : fresh.serviceRunning ? 'running' : 'stopped'),
  );
  $('control-network').replaceChildren(
    activityRow('Internet', yesNo(fresh.internetAvailable)),
    activityRow('Network type', fresh.networkType || '—'),
    activityRow('Wi-Fi enabled', yesNo(fresh.wifiEnabled)),
    activityRow('Mobile data enabled', yesNo(fresh.mobileDataEnabled)),
    activityRow('Hotspot enabled', fresh.hotspotEnabled === null ? 'not readable by apps on this Android version' : yesNo(fresh.hotspotEnabled)),
    activityRow('Bluetooth enabled', yesNo(fresh.bluetoothEnabled)),
    activityRow('Wi-Fi signal', fresh.wifiSignalDbm === null || fresh.wifiSignalDbm === undefined ? '—' : `${fresh.wifiSignalDbm} dBm`),
    activityRow('Cellular signal', fresh.cellularSignalDbm === null || fresh.cellularSignalDbm === undefined ? '—' : `${fresh.cellularSignalDbm} dBm`),
  );
  $('control-flashlight').replaceChildren(
    activityRow('Flashlight state', fresh.flashlightOn === null || fresh.flashlightOn === undefined ? 'unknown' : fresh.flashlightOn ? 'ON' : 'OFF'),
    activityRow('Camera flash', fresh.permissions?.CAMERA ? 'permission granted' : 'camera permission missing'),
  );
  $('control-termux').replaceChildren(
    activityRow('Termux installed', yesNo(fresh.termuxInstalled)),
    activityRow('Termux version', fresh.termuxVersion || '—'),
    activityRow('Termux:API installed', yesNo(fresh.termuxApiInstalled)),
    activityRow('Integration service', fresh.termuxBridgeReady ? 'ready' : 'not ready'),
    activityRow('Last Termux error', fresh.termuxStatus?.lastError || '—'),
  );
  const permissions = fresh.permissions || {};
  const permissionKeys = Object.keys(permissions).filter((key) => key !== 'missing');
  const permissionRows = permissionKeys.map((key) => activityRow(key, permissions[key] ? 'granted' : 'missing', permissions[key] ? 'ok' : 'warn'));
  $('control-permissions').replaceChildren(
    ...(permissionRows.length ? permissionRows : [el('li', { class: 'muted', text: 'The phone has not reported permissions yet.' })]),
    activityRow('SMS sync switch', fresh.smsEnabled ? 'on' : 'off'),
  );
  const apps = Array.isArray(fresh.installedApps) ? fresh.installedApps : [];
  $('apps-status').textContent = apps.length
    ? `${apps.length} app(s) reported at ${fmt(fresh.appsReportedAt)}`
    : 'No app list yet. Press "List installed apps" to ask the phone.';
  const appsList = $('apps-list');
  appsList.replaceChildren();
  for (const app of apps.slice(0, 300)) {
    appsList.append(el('span', { class: 'app-chip', text: app.label ? `${app.label} (${app.packageName})` : app.packageName }));
  }
  await renderCommands(fresh.id);
}

async function renderCommands(deviceId) {
  try {
    const data = await apiCall(`/devices/${deviceId}/commands?limit=20`);
    const list = $('control-commands');
    list.replaceChildren();
    if (data.commands.length === 0) {
      list.append(el('li', { class: 'muted', text: 'No commands yet.' }));
      return;
    }
    for (const command of data.commands.slice(0, 12)) {
      const detail = command.errorMessage
        ? command.errorMessage
        : command.result
          ? JSON.stringify(command.result).slice(0, 600)
          : 'waiting for the phone';
      const row = el('li', {}, el('b', { text: `${fmt(command.createdAt)} ${command.type} ` }), statusPill(command.status), el('span', { class: 'command-detail', text: ` ${detail}` }));
      list.append(row);
    }
  } catch (error) {
    $('control-commands').replaceChildren(el('li', { class: 'muted', text: `Could not load commands: ${error.message}` }));
  }
}

async function queueCommand(deviceId, type, payload) {
  try {
    const command = await apiCall(`/devices/${deviceId}/commands`, { method: 'POST', body: payload ? { type, payload } : { type } });
    toast(`Command queued: ${type} (${command.status})`);
    return command;
  } catch (error) {
    toast(error.message, true);
    return null;
  }
}

// ---- Terminal ----------------------------------------------------------------

let terminalDeviceId = '';

async function loadTerminal(quiet = false) {
  populateDeviceSelect('terminal-device', { roleFilter: 'primary_host' });
  const primaryDevices = deviceCache.filter((d) => d.role === 'primary_host');
  if (primaryDevices.length === 0) {
    $('terminal-status').replaceChildren(el('li', { class: 'muted', text: 'No primary execution host configured. Designate one in the Devices section.' }));
    $('terminal-commands').replaceChildren();
    $('terminal-events').replaceChildren();
    return;
  }
  const device = selectedDevice('terminal-device');
  if (!device) {
    $('terminal-status').replaceChildren(el('li', { class: 'muted', text: 'Select a device to see its Termux status.' }));
    $('terminal-commands').replaceChildren();
    $('terminal-events').replaceChildren();
    return;
  }
  if (!quiet || terminalDeviceId !== device.id) {
    try { await refreshDeviceCache(); } catch { /* keep the cached data */ }
  }
  terminalDeviceId = device.id;
  const fresh = deviceCache.find((item) => item.id === device.id) ?? device;
  $('terminal-status').replaceChildren(
    activityRow('Device', `${fresh.name} (${fresh.online ? 'online' : 'offline'})`),
    activityRow('Termux installed', yesNo(fresh.termuxInstalled)),
    activityRow('Termux version', fresh.termuxVersion || '—'),
    activityRow('Integration service', fresh.termuxBridgeReady ? 'ready' : 'not ready', fresh.termuxBridgeReady ? 'ok' : 'warn'),
    activityRow('Last Termux error', fresh.termuxStatus?.lastError || '—'),
  );
  try {
    const [runs, commands, events] = await Promise.all([
      apiCall(`/devices/${device.id}/terminal?limit=30`),
      apiCall(`/devices/${device.id}/commands?limit=30`),
      apiCall(`/devices/${device.id}/events?limit=30`),
    ]);
    const list = $('terminal-commands');
    list.replaceChildren();
    // Keep a local cache so SSE events can update runs without extra API calls.
    for (const run of runs.runs) {
      if (run.id) terminalRunCache.set(run.id, run);
    }
    if (runs.runs.length === 0) {
      list.append(el('li', { class: 'muted', text: 'No terminal commands yet.' }));
    } else {
      list.replaceChildren();
      for (const run of runs.runs) {
        const row = el('li', { class: 'terminal-history', 'data-run-id': run.id },
          el('b', { text: run.command }),
          el('span', { class: 'muted small', text: ` ${fmt(run.createdAt)} ` }),
          el('span', { class: 'status-pill', text: statusPillLabel(run.status) }),
          run.exitCode === null || run.exitCode === undefined ? '' : el('span', { class: 'muted small', text: ` exit ${run.exitCode}` }),
        );
        row.addEventListener('click', () => {
          terminalSelectedRunId = run.id;
          showRun(run, true);
        });
        list.append(row);
      }
      if (terminalSelectedRunId) {
        const selected = runs.runs.find((run) => run.id === terminalSelectedRunId);
        if (selected) showRun(selected, true);
        else showRun(findNewestRun(runs.runs), false);
      } else {
        showRun(findNewestRun(runs.runs), false);
      }
    }
    const outputs = runs.runs.map((run) => run.status);
    const latestDownload = runs.runs.find((run) => run.action === 'download');
    if (latestDownload && $('term-download-status')) {
      const statusNode = $('term-download-status');
      if (latestDownload.status === 'completed') {
        statusNode.textContent = `Download finished: ${latestDownload.destination || 'file saved'}${latestDownload.bytesDownloaded ? ` (${latestDownload.bytesDownloaded} bytes)` : ''}`;
        statusNode.className = 'note';
      } else if (latestDownload.status === 'failed') {
        statusNode.textContent = `Download failed: ${latestDownload.errorMessage || 'unknown error'}`;
        statusNode.className = 'note bad';
      } else {
        statusNode.textContent = `Downloading to ${latestDownload.destination || 'the selected folder'}… (${latestDownload.status})`;
        statusNode.className = 'note';
      }
    }
    if (outputs.some((status) => status === 'pending' || status === 'dispatched' || status === 'running')) {
      setTimeout(() => { if (state.activeView === 'terminal' && !$('app-view').hidden) loadTerminal(true); }, 2000);
    }
    const evList = $('terminal-events');
    evList.replaceChildren();
    if (events.events.length === 0) evList.append(el('li', { class: 'muted', text: 'No events.' }));
    else for (const event of events.events.slice(0, 15)) evList.append(eventRow(event));
    initTerminal();
    if (state.terminalMode === 'xterm' && runs.runs.length > 0) {
      const latest = runs.runs[runs.runs.length - 1];
      if (latest.stdout || latest.stderr || latest.errorMessage) {
        const output = [];
        if (latest.stdout) output.push(latest.stdout);
        if (latest.stderr) output.push(latest.stderr);
        if (latest.errorMessage) output.push(latest.errorMessage);
        state.term.write(output.join('\n'));
      }
      if (latest.exitCode !== null && latest.exitCode !== undefined) {
        state.term.write(`\nExit code: ${latest.exitCode}\n`);
      }
    }
    if (commands.commands.length === 0 && runs.runs.length === 0 && state.terminalMode === 'xterm') {
      state.term.write('No command run yet.\n');
    }
  } catch (error) { toast(error.message, true); }
}

function initTerminal() {
  if (state.term || state.terminalMode === 'fallback') return;
  const termEl = document.getElementById('term-js');
  const fallbackEl = $('terminal-output');
  if (!termEl || !fallbackEl) {
    console.warn('NEXORA: terminal elements missing; skipping terminal initialization.');
    state.terminalMode = 'fallback';
    return;
  }
  if (window.Terminal) {
    try {
      const term = new window.Terminal({
        cursorBlink: true,
        cursorStyle: 'block',
        theme: { foreground: '#d4d4d4', background: '#1e1e1e' },
        fontFamily: 'Menlo, Monaco, Consolas, "Courier New", monospace',
        fontSize: 13,
        convertEol: true,
      });
      term.open(termEl);
      state.term = term;
      state.terminalMode = 'xterm';
      termEl.hidden = false;
      fallbackEl.hidden = true;
    } catch (error) {
      console.warn(`NEXORA: xterm initialization failed: ${error.message}`);
      state.term = null;
      state.terminalMode = 'fallback';
      termEl.hidden = true;
      fallbackEl.hidden = false;
    }
  } else {
    console.warn('NEXORA: xterm.js did not load; using text fallback.');
    state.term = null;
    state.terminalMode = 'fallback';
    termEl.hidden = true;
    fallbackEl.hidden = false;
  }
}

function findNewestRun(runs) {
  return runs.find((run) => run.status === 'running' || run.status === 'dispatched' || run.status === 'pending') ?? runs[0];
}

let terminalSelectedRunId = null;

function showRun(run, pinned = false) {
  if (!run) {
    if (state.terminalMode === 'fallback') {
      const fb = $('terminal-output');
      if (fb) fb.textContent = 'No command run yet.';
    }
    return;
  }
  if (!pinned && terminalSelectedRunId) return;
  terminalSelectedRunId = pinned ? run.id : null;
  // Keep a local cache so SSE events can update this run without another API call.
  if (run.id) terminalRunCache.set(run.id, run);
  const completedAt = run.completedAt ? new Date(run.completedAt).toLocaleTimeString() : null;
  const lines = [];
  lines.push(elTerminalPrompt(run.command));
  lines.push(`status: ${run.status}${run.exitCode === null || run.exitCode === undefined ? '' : ` · exit code ${run.exitCode}`}`);
  if (run.destination) lines.push(`destination: ${run.destination}`);
  if (run.progressPercent !== null && run.progressPercent !== undefined) lines.push(`progress: ${run.progressPercent}%`);
  if (run.bytesDownloaded !== null && run.bytesDownloaded !== undefined) lines.push(`downloaded: ${run.bytesDownloaded}${run.bytesTotal ? ' / ' + run.bytesTotal : ''} bytes`);
  if (run.stdout) lines.push(elStdout(run.stdout));
  if (run.stderr) lines.push(elStderr(run.stderr));
  if (run.errorMessage && run.status !== 'completed') lines.push(elError(run.errorMessage));
  if (!run.stdout && !run.stderr && !run.errorMessage && run.status !== 'completed' && run.status !== 'failed') lines.push(waitingMessage());
  if (completedAt) lines.push(`completed at ${completedAt}`);
  if (run.startedAt) {
    const started = new Date(run.startedAt).getTime();
    const finished = run.completedAt ? new Date(run.completedAt).getTime() : Date.now();
    const wall = Math.round((finished - started) / 1000);
    if (wall >= 0) lines.push(`execution time: ${wall}s`);
  }
  const text = lines.join('\n');
  if (state.terminalMode === 'xterm' && state.term) {
    state.term.write(text + '\n');
    scrollTerminalToBottom();
  } else {
    const fallback = $('terminal-output');
    if (fallback) {
      fallback.textContent = text;
      fallback.scrollIntoView({ block: 'end' });
    }
  }
}

function elTerminalPrompt(command) {
  return `$ ${command}`;
}

function elStdout(text) {
  return text;
}

function elStderr(text) {
  return text;
}

function elError(text) {
  return text;
}

function waitingMessage() {
  return 'Waiting for the phone and Termux to return output…';
}

async function runTerminal() {
  const device = selectedDevice('terminal-device');
  const command = $('terminal-input').value.trim();
  if (!device) return toast('Select a device first.', true);
  if (!command) return toast('Type a command first.', true);
  const button = $('terminal-run');
  button.disabled = true;
  try {
    const run = await apiCall(`/devices/${device.id}/terminal`, { method: 'POST', body: { command } });
    terminalSelectedRunId = run.id;
    $('terminal-input').value = '';
    showRun(run, true);
    toast('Command queued. It runs when the phone collects the queue.');
    if (state.activeView === 'terminal') loadTerminal(true);
  } catch (error) {
    toast(error.message, true);
  } finally {
    button.disabled = false;
  }
}

async function runTerminalAction(action, payload) {
  const device = selectedDevice('terminal-device');
  if (!device) return toast('Select a device first.', true);
  try {
    const run = await apiCall(`/devices/${device.id}/terminal/actions`, { method: 'POST', body: { action, ...payload } });
    terminalSelectedRunId = run.id;
    if (action === 'download') {
      $('term-download-status').textContent = `Downloading to ${run.destination || 'the selected folder'}…`;
      $('term-download-status').className = 'note';
    }
    showRun(run, true);
    toast('Command queued. It runs when the phone collects the queue.');
    if (state.activeView === 'terminal') loadTerminal(true);
  } catch (error) {
    toast(error.message, true);
    if (action === 'download') {
      $('term-download-status').textContent = `Could not start the download: ${error.message}`;
      $('term-download-status').className = 'note bad';
    }
  }
}

// ---- SMS ---------------------------------------------------------------------

async function loadSms(quiet = false) {
  populateDeviceSelect('sms-device');
  const device = selectedDevice('sms-device');
  if (!device) {
    $('sms-state').textContent = 'Select a device.';
    $('sms-list').replaceChildren(el('li', { class: 'muted', text: 'No messages.' }));
    return;
  }
  if (!quiet) {
    try { await refreshDeviceCache(); } catch { /* keep the cached data */ }
  }
  const fresh = deviceCache.find((item) => item.id === device.id) ?? device;
  $('sms-state').textContent = `Sync switch: ${fresh.smsEnabled ? 'ON' : 'OFF'} · SMS permission on phone: ${fresh.smsPermission ? 'granted' : 'not granted'} · last sync: ${fmt(fresh.smsLastSyncedAt)}`;
  const progress = $('sms-progress');
  progress.replaceChildren(
    activityRow('Sync status', fresh.smsSyncStatus || 'idle'),
    activityRow('Messages on phone', String(fresh.smsSyncTotal ?? 0)),
    activityRow('Synced to server', String(fresh.smsSyncedCount ?? 0)),
    activityRow('Authentication codes skipped', String(fresh.smsOtpFiltered ?? 0)),
    activityRow('Last sync', fmt(fresh.smsLastSyncedAt)),
    activityRow('Started', fmt(fresh.smsSyncStartedAt)),
    activityRow('Completed', fmt(fresh.smsSyncCompletedAt)),
  );
  if (fresh.smsSyncError) progress.append(activityRow('Last error', fresh.smsSyncError, 'bad'));
  try {
    const data = await apiCall(`/devices/${device.id}/sms?limit=100`);
    const list = $('sms-list');
    list.replaceChildren();
    if (data.messages.length === 0) {
      list.append(el('li', { class: 'muted', text: fresh.smsEnabled ? 'No synced messages yet. Press "Sync now" or wait for the phone to sync.' : 'SMS sync is off.' }));
      return;
    }
    for (const message of data.messages) {
      list.append(el('li', { class: 'sms-item' },
        el('div', { class: 'sms-head' },
          el('b', { text: message.sender || 'unknown sender' }),
          el('span', { class: 'muted small', text: fmt(message.receivedAt) }),
        ),
        el('p', { class: 'sms-body', text: message.body }),
      ));
    }
  } catch (error) {
    $('sms-list').replaceChildren(el('li', { class: 'muted', text: `Could not load SMS: ${error.message}` }));
  }
}

async function setSmsSync(enabled) {
  const device = selectedDevice('sms-device');
  if (!device) return toast('Select a device first.', true);
  try {
    await apiCall(`/devices/${device.id}/sms`, { method: 'PATCH', body: { enabled } });
    toast(enabled ? 'SMS sync turned on. The phone must have SMS permission.' : 'SMS sync turned off.');
    await loadSms();
  } catch (error) { toast(error.message, true); }
}

// ---- Connection / SIM --------------------------------------------------------

// ---- Service start/stop ------------------------------------------------------

function toggleMore() {
  const sheet = $('more-sheet');
  if (!sheet) return;
  const open = sheet.hidden;
  sheet.hidden = !open;
  $('more-nav').setAttribute('aria-expanded', open ? 'true' : 'false');
}

function closeMore() {
  const sheet = $('more-sheet');
  if (sheet) sheet.hidden = true;
  const button = $('more-nav');
  if (button) button.setAttribute('aria-expanded', 'false');
}

function renderServiceState(device) {
  const on = device ? device.serviceRunning === true : false;
  const online = device ? device.online : null;
  const pill = $('service-onoff');
  if (!pill) return;
  pill.textContent = device ? (on ? 'ON' : 'OFF') : '—';
  pill.className = `pill ${device ? (on ? 'ok' : 'warn') : ''}`;
  const toggle = $('service-toggle');
  toggle.setAttribute('aria-checked', on ? 'true' : 'false');
  toggle.classList.toggle('on', on);
  toggle.querySelector('.switch-label').textContent = on ? 'ON' : 'OFF';
  const onlineText = online === true ? 'online' : online === false ? 'offline' : '—';
  $('service-state').textContent = device
    ? `${device.name} — service ${on ? 'running' : 'stopped'} · phone ${onlineText} · last heartbeat ${fmt(device.lastSeenAt)}`
    : 'Select a device.';
}

function serviceStatusText(status) {
  switch (status) {
    case 'pending': return 'Pending: the phone is offline. The command runs when it reconnects.';
    case 'dispatched': return 'Delivered to the phone. Waiting for the phone to confirm.';
    case 'running': return 'The phone is running the command.';
    case 'completed': return 'Completed: the phone confirmed the action.';
    case 'failed': return 'Failed: the phone reported an error.';
    case 'cancelled': return 'Cancelled before the phone ran it.';
    default: return status;
  }
}

async function requestService(action) {
  const device = selectedDevice('conn-device');
  if (!device) return toast('Select a device first.', true);
  if (action === 'stop' && !confirm(`Stop the NEXORA service on "${device.name}"? The phone stops sending heartbeats until you start it again.`)) return;
  const type = action === 'start' ? 'request_service_start' : 'request_service_stop';
  const note = $('service-action');
  note.className = 'note';
  note.textContent = 'Sending the command…';
  try {
    const command = await apiCall(`/devices/${device.id}/commands`, { method: 'POST', body: { type } });
    note.textContent = serviceStatusText(command.status);
    await waitForServiceCommand(device.id, command.id, note);
  } catch (error) {
    note.className = 'note bad';
    note.textContent = `Could not send the command: ${error.message}`;
    toast(error.message, true);
  }
}

async function waitForServiceCommand(deviceId, commandId, note) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    let command = null;
    try {
      command = await apiCall(`/devices/${deviceId}/commands/${commandId}`);
    } catch { /* retry until the deadline */ }
    if (command) {
      note.className = command.status === 'failed' ? 'note bad' : 'note';
      note.textContent = serviceStatusText(command.status) +
        (command.errorMessage ? ` ${command.errorMessage}` : '');
      if (['completed', 'failed', 'cancelled'].includes(command.status)) {
        // Give the phone a moment to send its final heartbeat.
        await new Promise((resolve) => setTimeout(resolve, 2500));
        try { await refreshDeviceCache(); } catch { /* keep cache */ }
        renderServiceState(deviceCache.find((item) => item.id === deviceId) ?? null);
        if (command.status === 'completed') toast('The phone confirmed the service action.');
        return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  note.textContent = 'No confirmation yet. The command stays in the queue until the phone answers.';
}

async function loadConnection(quiet = false) {
  populateDeviceSelect('conn-device');
  const device = selectedDevice('conn-device');
  if (!device) {
    $('conn-status').textContent = 'Select a device.';
    $('conn-pending').replaceChildren();
    $('conn-results').replaceChildren();
    renderServiceState(null);
    return;
  }
  if (!quiet) {
    try { await refreshDeviceCache(); } catch { /* keep the cached data */ }
  }
  const fresh = deviceCache.find((item) => item.id === device.id) ?? device;
  // Compute online status based on last heartbeat TTL
  const now = Date.now();
  const ttl = 120_000; // 120 seconds, matching server config
  const lastSeen = fresh.lastSeenAt ? new Date(fresh.lastSeenAt).getTime() : null;
  const isOnline = lastSeen !== null && now - lastSeen <= ttl;
  const onlineClass = isOnline ? 'ok' : 'warn';
  const onlineText = isOnline ? 'online' : 'offline';
  renderServiceState(fresh);
  $('conn-status').textContent = `${fresh.name} — ${onlineText} · last heartbeat ${fmt(fresh.lastSeenAt)} · ping ${fresh.pingMs !== null ? `${fresh.pingMs} ms` : '—'}`;
  $('conn-status').className = `muted small ${onlineClass}`;
  try {
    // Measure server reachability with a lightweight ping
    const pingStart = Date.now();
    await apiCall(`/devices/${device.id}/commands?limit=1`);
    const pingEnd = Date.now();
    const pingMs = pingEnd - pingStart;
    fresh.pingMs = pingMs;
    // Show recent command results
    const data = await apiCall(`/devices/${device.id}/commands?limit=50`);
    const pending = data.commands.filter((command) => ['pending', 'dispatched', 'running'].includes(command.status));
    const done = data.commands.filter((command) => ['completed', 'failed', 'cancelled'].includes(command.status));
    const pList = $('conn-pending');
    pList.replaceChildren();
    if (pending.length === 0) pList.append(el('li', { class: 'muted', text: 'No pending commands.' }));
    else for (const command of pending) pList.append(el('li', {}, el('b', { text: `${fmt(command.createdAt)} ` }), statusPill(command.status), el('span', { text: ` ${command.type}` })));
    const rList = $('conn-results');
    rList.replaceChildren();
    if (done.length === 0) rList.append(el('li', { class: 'muted', text: 'No results yet.' }));
    else for (const command of done.slice(0, 20)) {
      const type = command.type;
      const detail = command.errorMessage
        ? `${fmt(command.completedAt || command.createdAt)} ${type} — ${command.errorMessage}`
        : `${fmt(command.completedAt || command.createdAt)} ${type}`;
      rList.append(
        el('li', {},
          el('b', { text: detail }),
          statusPill(command.status),
          el('span', { text: type })
        )
      );
    }
  } catch (error) {
    toast(error.message, true);
    // Still show status even if ping fails
    renderServiceState(fresh);
    $('conn-status').textContent = `${fresh.name} — ${fresh.online ? 'online' : 'offline'} · last heartbeat ${fmt(fresh.lastSeenAt)}`;
    $('conn-status').className = `muted small ${fresh.online ? 'ok' : 'warn'}`;
  }
}

async function loadSim() {
  populateDeviceSelect('sim-device');
  const device = selectedDevice('sim-device');
  const container = $('sim-info');
  if (!device) { container.replaceChildren(); return; }
  container.replaceChildren();
  const info = device.simInfo || {};
  const slots = Array.isArray(info.slots) ? info.slots : [];
  if (slots.length === 0) {
    container.append(el('li', { class: 'muted', text: 'No SIM information reported yet. Use Control → Ask phone for state.' }));
  } else {
    for (const slot of slots) {
      container.append(el('li', {}, el('b', { text: `Slot ${slot.slot ?? '?'}: ` }), el('span', { text: `${slot.available ? 'available' : 'not available'} · carrier ${slot.carrier || '—'} · ${slot.registered ? 'registered' : 'not registered'} · signal ${slot.signal ?? '—'}` })));
    }
  }
}

async function loadDeviceStatus() {
  populateDeviceSelect('sim-device');
  const device = selectedDevice('sim-device');
  const fresh = deviceCache.find((item) => item.id === device.id) ?? device;
  if (!device) {
    $('device-name').textContent = '—';
    $('device-model').textContent = '—';
    $('android-version').textContent = '—';
    $('battery-percent').textContent = '—';
    $('charging-status').textContent = '—';
    $('temperature').textContent = '—';
    $('wifi-status').textContent = '—';
    $('mobile-network').textContent = '—';
    $('network-type').textContent = '—';
    $('internet-status').textContent = '—';
    $('bluetooth-status').textContent = '—';
    $('flashlight-status').textContent = '—';
    $('hotspot-status').textContent = '—';
    $('gps-permission').textContent = '—';
    $('sim1-presence').textContent = '—';
    $('sim1-carrier').textContent = '—';
    $('sim1-signal').textContent = '—';
    $('sim1-network').textContent = '—';
    $('sim1-registration').textContent = '—';
    $('sim2-presence').textContent = '—';
    $('sim2-carrier').textContent = '—';
    $('sim2-signal').textContent = '—';
    $('sim2-network').textContent = '—';
    $('sim2-registration').textContent = '—';
    return;
  }
  $('device-name').textContent = fresh.name || '—';
  $('device-model').textContent = fresh.model || '—';
  $('android-version').textContent = fresh.osVersion || '—';
  $('battery-percent').textContent = fresh.batteryLevel === null ? '—' : `${fresh.batteryLevel}%`;
  $('charging-status').textContent = yesNo(fresh.charging);
  $('temperature').textContent = fresh.cellularSignalDbm !== null || fresh.wifiSignalDbm !== null ? (fresh.cellularSignalDbm !== null ? `Cellular: ${fresh.cellularSignalDbm} dBm` : `Wi-Fi: ${fresh.wifiSignalDbm} dBm`) : '—';
  $('wifi-status').textContent = yesNo(fresh.wifiEnabled);
  $('mobile-network').textContent = yesNo(fresh.mobileDataEnabled);
  $('network-type').textContent = fresh.networkType || '—';
  $('internet-status').textContent = yesNo(fresh.internetAvailable);
  $('bluetooth-status').textContent = yesNo(fresh.bluetoothEnabled);
  $('flashlight-status').textContent = fresh.flashlightOn === null ? 'unknown' : fresh.flashlightOn ? 'ON' : 'OFF';
  $('hotspot-status').textContent = fresh.hotspotEnabled === null ? 'not readable' : yesNo(fresh.hotspotEnabled);
  const perms = fresh.permissions || {};
  $('gps-permission').textContent = perms.LOCATION ? 'granted' : 'missing';
  const simInfo = fresh.simInfo || {};
  const simSlots = Array.isArray(simInfo.slots) ? simInfo.slots : [];
  for (let i = 0; i < 2; i++) {
    const slot = simSlots[i] || {};
    $(`sim${i+1}-presence`).textContent = slot.available ? 'present' : 'not present';
    $(`sim${i+1}-carrier`).textContent = slot.carrier || '—';
    $(`sim${i+1}-signal`).textContent = slot.signalDbm !== undefined ? `${slot.signalDbm} dBm` : '—';
    $(`sim${i+1}-network`).textContent = slot.networkType || '—';
    $(`sim${i+1}-registration`).textContent = slot.registered ? 'registered' : 'not registered';
  }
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
  status.textContent = state.sse ? 'live' : 'polling (fallback)';
  status.className = `pill ${state.sse ? 'ok' : 'warn'}`;
  const updated = $('live-updated');
  if (updated) updated.textContent = state.sse ? `Last update: ${new Date().toLocaleTimeString()}` : 'Live stream is down. The dashboard falls back to polling every 5 seconds.';
  updateTerminalConnectionIndicator();
}

function updateTerminalConnectionIndicator() {
  const pill = $('terminal-connection');
  const name = $('terminal-connection-name');
  const device = selectedDevice('terminal-device');
  if (!pill) return;
  if (!state.sse) {
    pill.textContent = 'OFFLINE';
    pill.className = 'connection-pill offline';
  } else if (state.sseReconnectTimer) {
    pill.textContent = 'RECONNECTING';
    pill.className = 'connection-pill reconnecting';
  } else {
    pill.textContent = 'LIVE';
    pill.className = 'connection-pill live';
  }
  if (name) name.textContent = device ? `${device.name} · ${device.online ? 'online' : 'offline'}` : '';
}

function startLive() {
  if (state.sse && state.sseController) return;
  if (state.sse && !state.sseController) {
    // Stream object was closed; start a fresh connection.
    state.sse = false;
  }
  connectLive();
}

function connectLive() {
  if (state.sseController) {
    try { state.sseController.abort(); } catch { /* ignore */ }
  }
  state.sseReconnectAttempts = 0;
  const controller = new AbortController();
  state.sseController = controller;
  state.sse = false;
  fetch('/api/v1/stream', {
    headers: { authorization: `Bearer ${state.accessToken}` },
    signal: controller.signal,
  }).then(handleLiveResponse).catch(handleLiveFailure);
}

function handleLiveResponse(response) {
  if (!response.ok || !response.body) {
    handleLiveFailure(new Error('stream failed'));
    return;
  }
  state.sse = true;
  state.sseReconnectAttempts = 0;
  renderLiveStatus();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  readLoop();
  function readLoop() {
    reader.read().then((result) => {
      if (result.done) { handleLiveFailure(new Error('stream closed')); return; }
      buffer += decoder.decode(result.value, { stream: true });
      const chunks = buffer.split('\n\n');
      buffer = chunks.pop();
      for (const chunk of chunks) {
        if (!chunk.trim()) continue;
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
            handleDeviceEvent(event);
          } catch { /* ignore malformed events */ }
        }
      }
      readLoop();
    }).catch(() => { handleLiveFailure(new Error('read failed')); });
  }
  readLoop();
}

function handleLiveFailure() {
  state.sse = false;
  state.sseController = null;
  renderLiveStatus();
  // Reconnect with exponential backoff, up to 30 seconds.
  if (state.accessToken) {
    const delay = Math.min(30_000, 1000 + (state.sseReconnectAttempts * 2_000));
    state.sseReconnectAttempts += 1;
    if (state.sseReconnectTimer) clearTimeout(state.sseReconnectTimer);
    state.sseReconnectTimer = setTimeout(connectLive, delay);
  }
}

function stopLive() {
  if (state.sseReconnectTimer) { clearTimeout(state.sseReconnectTimer); state.sseReconnectTimer = null; }
  if (state.sseController) { try { state.sseController.abort(); } catch { /* ignore */ } }
  state.sseController = null;
  state.sse = false;
  state.sseReconnectAttempts = 0;
}

function handleDeviceEvent(event) {
  if (event.type === 'state' && event.metadata && event.metadata.device) {
    const device = event.metadata.device;
    const index = deviceCache.findIndex((item) => item.id === device.id);
    if (index >= 0) deviceCache[index] = device;
    else deviceCache.push(device);
    if (state.activeView === 'devices') loadControl(true);
    if (state.activeView === 'connection') {
      renderServiceState(deviceCache.find((item) => item.id === selectedDevice('conn-device')?.id) ?? null);
      loadConnection(true);
    }
    if (state.activeView === 'sms') loadSms(true);
    if (state.activeView === 'terminal') {
      updateTerminalDeviceStatus(device);
    }
    if (state.activeView === 'overview') loadOverview();
  } else {
    prependLive(event);
    if (state.activeView === 'overview') loadOverview();
  }
  // Terminal-specific real-time updates from the SSE stream.
  if (state.activeView === 'terminal') {
    applyTerminalSseEvent(event);
  }
}

function updateTerminalDeviceStatus(device) {
  if (!device) return;
  $('terminal-status').replaceChildren(
    activityRow('Device', `${device.name} (${device.online ? 'online' : 'offline'})`),
    activityRow('Termux installed', yesNo(device.termuxInstalled)),
    activityRow('Termux version', device.termuxVersion || '—'),
    activityRow('Integration service', device.termuxBridgeReady ? 'ready' : 'not ready', device.termuxBridgeReady ? 'ok' : 'warn'),
    activityRow('Last Termux error', device.termuxStatus?.lastError || '—'),
  );
}

function applyTerminalSseEvent(event) {
  // The SSE event is a DeviceEvent: { id, deviceId, deviceName, type, message, metadata, createdAt }.
  const deviceId = event.deviceId;
  if (!deviceId) return;

  const eventType = event.type;
  if (eventType !== 'command_completed' && eventType !== 'command_failed' && eventType !== 'command_dispatched' && eventType !== 'command_queued') {
    return;
  }

  // The runId is in metadata for terminal events.
  const metadata = (event.metadata || {});
  const runId = (metadata.runId || '') + '';
  if (!runId) return;

  // For completion events, always fetch the latest run from the server so the
  // real stdout, stderr, exit code and error message are shown. The SSE event
  // only carries the runId, exitCode and errorMessage; the full output comes
  // from the terminal run endpoint.
  if (eventType === 'command_completed' || eventType === 'command_failed') {
    fetchTerminalRun(runId, deviceId);
    return;
  }

  let run = terminalRunCache.get(runId);
  if (!run) {
    fetchTerminalRun(runId, deviceId);
    return;
  }

  if (eventType === 'command_dispatched') {
    run = { ...run, status: 'dispatched' };
  } else if (eventType === 'command_queued') {
    run = { ...run, status: 'queued' };
  }

  terminalRunCache.set(runId, run);
  showRun(run, run.id === terminalSelectedRunId);
  updateTerminalCommandHistory(run.id, run.status);
  scrollTerminalToBottom();
}

function fetchTerminalRun(runId, deviceId) {
  apiCall(`/devices/${deviceId}/terminal/${runId}`).then((run) => {
    terminalRunCache.set(runId, run);
    showRun(run, run.id === terminalSelectedRunId);
    updateTerminalCommandHistory(runId, run.status);
    scrollTerminalToBottom();
  }).catch(() => { /* ignore fetch failures for SSE-driven updates */ });
}

function updateTerminalCommandHistory(runId, status) {
  const row = document.querySelector(`#terminal-commands li[data-run-id="${runId}"]`);
  if (!row) return;
  const pill = row.querySelector('.status-pill');
  if (pill) {
    const tone = status === 'completed' ? 'ok' : status === 'failed' || status === 'cancelled' ? 'bad' : 'warn';
    const label = status === 'dispatched' ? 'delivered' : status;
    pill.className = `pill ${tone}`;
    pill.textContent = label;
  }
}

function scrollTerminalToBottom() {
  if (state.terminalMode === 'xterm' && state.term) {
    requestAnimationFrame(() => {
              try { if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { state.term.scrollToBottom(); }); else state.term.scrollToBottom(); } catch { /* xterm may not expose this */ }
    });
  } else {
    const fb = $('terminal-output');
    if (fb) fb.scrollIntoView({ block: 'end' });
  }
}

async function loadSecurity() {
  try {
    const me = await apiCall('/auth/me');
    $('account-details').replaceChildren(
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

function populateDeviceSelect(selectId, options = {}) {
  const select = $(selectId);
  if (!select) return;
  const current = select.value;
  const roleFilter = options.roleFilter || null;
  select.replaceChildren(el('option', { value: '', text: 'Select a device' }));
  for (const device of deviceCache) {
    if (roleFilter && device.role !== roleFilter) continue;
    const label = device.role === 'primary_host' ? `${device.name} (Execution device)` : device.role === 'controller' ? `${device.name} (Controller)` : device.name;
    select.append(el('option', { value: device.id, text: label }));
  }
  select.value = current;
}

// ---- Wiring ------------------------------------------------------------------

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

  for (const tab of document.querySelectorAll('.tab, .mobile-nav-item[data-view], .more-item[data-view]')) {
    tab.addEventListener('click', () => switchView(tab.dataset.view));
  }
  if ($('more-nav')) $('more-nav').addEventListener('click', toggleMore);
  if ($('more-close')) $('more-close').addEventListener('click', closeMore);
  if ($('more-sheet')) $('more-sheet').addEventListener('click', (event) => { if (event.target === $('more-sheet')) closeMore(); });
  window.addEventListener('hashchange', () => {
    if ($('app-view').hidden) return;
    const route = location.hash.replace('#', '');
    if (route === state.activeView) return;
    switchView(VIEWS.includes(route) ? route : 'overview');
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
  $('log-device').addEventListener('change', loadLogs);

  // Control
  $('control-device').addEventListener('change', () => loadControl());
  $('control-refresh').addEventListener('click', () => loadControl());
  $('control-request-state').addEventListener('click', async () => {
    const device = selectedDevice('control-device');
    if (!device) return toast('Select a device first.', true);
    await queueCommand(device.id, 'get_device_state');
    await renderCommands(device.id);
  });
  for (const [id, on] of [['flashlight-on', true], ['flashlight-off', false]]) {
    $(id).addEventListener('click', async () => {
      const device = selectedDevice('control-device');
      if (!device) return toast('Select a device first.', true);
      await queueCommand(device.id, 'set_flashlight', { on });
      await renderCommands(device.id);
    });
  }
  for (const button of document.querySelectorAll('[data-panel]')) {
    button.addEventListener('click', async () => {
      const device = selectedDevice('control-device');
      if (!device) return toast('Select a device first.', true);
      await queueCommand(device.id, 'open_network_settings', { panel: button.dataset.panel });
      await renderCommands(device.id);
    });
  }
  $('termux-check').addEventListener('click', async () => {
    const device = selectedDevice('control-device');
    if (!device) return toast('Select a device first.', true);
    await queueCommand(device.id, 'check_termux');
    await renderCommands(device.id);
  });
  $('termux-setup').addEventListener('click', async () => {
    const device = selectedDevice('control-device');
    if (!device) return toast('Select a device first.', true);
    await queueCommand(device.id, 'request_termux_setup');
    await renderCommands(device.id);
  });
  $('request-sms-permission').addEventListener('click', async () => {
    const device = selectedDevice('control-device');
    if (!device) return toast('Select a device first.', true);
    await queueCommand(device.id, 'request_sms_permission');
    await renderCommands(device.id);
  });
  $('list-apps').addEventListener('click', async () => {
    const device = selectedDevice('control-device');
    if (!device) return toast('Select a device first.', true);
    await queueCommand(device.id, 'list_apps');
    await renderCommands(device.id);
  });

  // Terminal
  $('refresh-terminal').addEventListener('click', () => { loadTerminal(); updateTerminalConnectionIndicator(); });
  $('terminal-device').addEventListener('change', () => { terminalSelectedRunId = null; loadTerminal(); updateTerminalConnectionIndicator(); });
  $('terminal-form').addEventListener('submit', (event) => { event.preventDefault(); runTerminal(); });
  $('term-list').addEventListener('click', () => runTerminalAction('list', { path: $('term-path').value.trim() || '/sdcard/Download' }));
  $('term-mkdir').addEventListener('click', () => runTerminalAction('mkdir', { path: $('term-path').value.trim() || '/sdcard/Download/new-folder' }));
  $('term-copy').addEventListener('click', () => runTerminalAction('copy', { from: $('term-from').value.trim(), to: $('term-to').value.trim() }));
  $('term-move').addEventListener('click', () => runTerminalAction('move', { from: $('term-from').value.trim(), to: $('term-to').value.trim() }));
  $('term-download').addEventListener('click', () => runTerminalAction('download', {
    url: $('term-url').value.trim(),
    directory: $('term-dir').value.trim() || '/sdcard/Download',
    filename: $('term-name').value.trim() || undefined,
  }));

  // SMS
  $('refresh-sms').addEventListener('click', () => loadSms());
  $('sms-device').addEventListener('change', () => loadSms());
  $('sms-enable').addEventListener('click', () => setSmsSync(true));
  $('sms-disable').addEventListener('click', () => setSmsSync(false));
  $('sms-sync-now').addEventListener('click', async () => {
    const device = selectedDevice('sms-device');
    if (!device) return toast('Select a device first.', true);
    try {
      await apiCall(`/devices/${device.id}/sms/sync`, { method: 'POST', body: { mode: 'incremental' } });
      toast('New-message sync requested. The phone runs it on the next connection.');
      await loadSms();
    } catch (error) { toast(error.message, true); }
  });
  $('sms-full-sync').addEventListener('click', async () => {
    const device = selectedDevice('sms-device');
    if (!device) return toast('Select a device first.', true);
    if (!confirm(`Run a full historical SMS sync on "${device.name}"? Authentication codes are never stored.`)) return;
    try {
      await apiCall(`/devices/${device.id}/sms/sync`, { method: 'POST', body: { mode: 'full' } });
      toast('Full historical sync requested. It runs in batches; progress appears below.');
      await loadSms();
    } catch (error) { toast(error.message, true); }
  });

  // Connection
  $('refresh-connection').addEventListener('click', () => loadConnection());
  $('conn-device').addEventListener('change', () => loadConnection());
  const bindConn = (id, type) => {
    $(id).addEventListener('click', async () => {
      const device = selectedDevice('conn-device');
      if (!device) return toast('Select a device first.', true);
      await queueCommand(device.id, type);
      await loadConnection();
    });
  };
  bindConn('conn-recover', 'request_connection_recovery');
  bindConn('conn-refresh', 'refresh_status');

  // Service switch: the website asks, the phone confirms.
  $('service-start').addEventListener('click', () => requestService('start'));
  $('service-stop').addEventListener('click', () => requestService('stop'));
  $('service-toggle').addEventListener('click', () => {
    const device = selectedDevice('conn-device');
    if (!device) return toast('Select a device first.', true);
    requestService(device.serviceRunning ? 'stop' : 'start');
  });
  $('conn-device').addEventListener('change', () => { renderServiceState(selectedDevice('conn-device')); });

  $('refresh-sim').addEventListener('click', loadSim);
  $('sim-device').addEventListener('change', loadSim);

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
      const note = $('pair-result');
      note.replaceChildren();
      note.append(document.createTextNode(`Paired "${result.device.name}". The device token is only shown once: `));
      const tokenEl = document.createElement('code');
      tokenEl.className = 'code';
      tokenEl.style.userSelect = 'all';
      tokenEl.style.wordBreak = 'break-all';
      tokenEl.textContent = result.deviceToken;
      note.append(tokenEl);
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn compact';
      copyBtn.textContent = 'Copy device token';
      copyBtn.style.marginLeft = '8px';
      copyBtn.addEventListener('click', async () => {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(result.deviceToken);
          } else {
            const ta = document.createElement('textarea');
            ta.value = result.deviceToken;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.append(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
          }
          const n = result.deviceToken.length;
          toast(`Device token copied (${n} characters).`);
          copyBtn.textContent = 'Copied';
          setTimeout(() => { copyBtn.textContent = 'Copy device token'; }, 2000);
        } catch (error) {
          toast(`Copy failed: ${error.message}`, true);
        }
      });
      note.append(copyBtn);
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
  try {
    wireApp();
  } catch (error) {
    // A missing control must not stop the rest of the app from booting.
    warnMissing('app-controls'); console.warn(`NEXORA: could not wire app controls: ${error.message}`);
  }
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

boot().catch((error) => { console.error(`NEXORA: boot failed: ${error.message}`); });
// Expose a test-only bridge so smoke tests can invoke the real SSE handler
// from the same closure without reimplementing it.
state.__test = state.__test || {};
state.__test.handleTerminalSseEvent = function (event) { applyTerminalSseEvent(event); };
window.__nexoraState = state;
