# Termux integration and phone permissions

NEXORA runs commands in the real Termux app on your own phone. It is not a
simulated terminal. Commands go through the supported Termux `RUN_COMMAND`
interface, and Termux returns the real stdout, stderr and exit code.

## 1. Install Termux

1. Install Termux from F-Droid: <https://f-droid.org/packages/com.termux/>
   The Google Play build is not maintained; use F-Droid.
2. Optional: install Termux:API from F-Droid if you want other Termux tools.
3. Open Termux once so it creates its home directory.

## 2. Allow external commands (required)

In Termux run:

```sh
echo allow-external-apps=true >> ~/.termux/termux.properties
termux-reload-settings
```

Termux refuses every external command while this setting is false. NEXORA shows
the exact Termux error in the Terminal section when this happens.

## 3. Allow NEXORA to run commands in Termux

On the phone open:

`Android Settings` → `Apps` → `NEXORA` → `Permissions` → `Additional permissions`
→ enable **Run commands in Termux environment**.

This is a normal Android permission (`com.termux.permission.RUN_COMMAND`). The
owner can revoke it at any time; NEXORA reports it as missing and stops sending
commands until it is restored.

## 4. Phone permissions NEXORA asks for

| Permission | Why NEXORA needs it | What happens without it |
| --- | --- | --- |
| Notifications | The required background-service notification | Android may hide the service notification |
| Camera | Flashlight on/off | Flashlight commands fail with a clear message |
| Phone state | Mobile data state, SIM and signal information | Those fields show "unknown" |
| SMS read | The SMS section, only after you turn sync on | SMS section stays empty |
| SMS receive | Detect new messages while the app runs | SMS sync happens on the normal 5 minute cycle only |
| Bluetooth connect (Android 12+) | Bluetooth on/off state | Bluetooth state shows "unknown" |
| Location (optional) | Signal quality on some Android versions | Signal quality may show "unknown" |

NEXORA asks only for permissions that are still missing. If you revoke one, the
app shows it as **missing** on the main screen and in the website Control tab.

## 5. Keep the background service alive

- Open NEXORA and press **START SERVICE** once after pairing. The app shows
  **BACKGROUND SERVICE: ON** in green. **STOP SERVICE** turns the service, the
  notification and the 15-minute recovery job off. START turns them back on.
- Android shows a permanent NEXORA notification. It is required by Android and it
  makes the service visible and stoppable by the owner.
- Set battery use to **Unrestricted**: `Settings` → `Apps` → `NEXORA` → `Battery`.
- The service reconnects by itself with a backoff of 2s, 5s, 10s, 20s, then 30s.
- A WorkManager job checks every 15 minutes and restarts the service after a reboot
  or a service kill, but only while the owner switch is ON.

## 6. Start and stop from the website

The website Connection section has a toggle and two buttons: **START DEVICE
SERVICE** and **STOP DEVICE SERVICE**. The website only sends a command. The
dashboard shows the real state of that command: pending, delivered, running,
completed or failed. Success appears only after the phone reports it.

Limits you cannot bypass from the website:

- Android Force Stop stops all app processes. A website command cannot start them.
- If the service switch is OFF on the phone, no heartbeat arrives, so the command
  waits in the queue until you press START SERVICE on the phone.
- Battery optimisation and vendor task killers can stop background apps.

The HTTP 400 that older builds showed on every heartbeat came from a strict server
validation rule. The heartbeat schema now accepts extra diagnostic fields, so the
server no longer rejects a real Termux status payload.
- Android **Force Stop** from system settings always stops the app. No app can
  recover from Force Stop until the owner opens it again. NEXORA does not claim
  otherwise.

## 6. Run a command from the website

1. Sign in to the NEXORA console.
2. Open **Terminal** and select the phone.
3. Check that **Termux installed** and **Integration service** show ready.
4. Type a command, for example `uname -a`, and press **Run in Termux**.
5. The command is queued. The phone collects it on its next heartbeat (within 30s).
   States: pending → delivered → running → completed or failed.
6. Real output, error output and the exit code appear in the console.
7. Command history stays on the server so you can review it later.

If the phone is offline the command waits in the server queue and is delivered
after the connection returns.

## 7. SMS

- SMS is off by default on the server and on the phone.
- Turn it on in the website **SMS** tab (or on the phone). The phone also needs the
  SMS permission.
- Messages are read from the phone inbox, sent over HTTPS and stored encrypted with
  AES-256-GCM on the server.
- Turn it off at any time; the phone stops reading new messages immediately.
- NEXORA never hides this collection and never tries to read authentication codes
  for its own use.

## 8. What Android does not allow

- A normal app cannot turn Wi-Fi, mobile data, hotspot or Bluetooth on or off on
  current Android versions. NEXORA reports the real state and opens the real
  settings screen when you press those buttons. It never pretends the change
  happened.
- Hotspot state is often not readable by apps. NEXORA shows "not readable by apps
  on this Android version" instead of a guess.
- The app list can be limited by Android package visibility rules.
- Termux output is capped by Termux at about 100 KB per command.

## 9. Troubleshooting

| Symptom | Fix |
| --- | --- |
| "Termux is not installed" | Install Termux from F-Droid, then press Check Termux |
| "The Termux permission is not granted" | Enable Additional permission for NEXORA in Android settings |
| Termux returns `allow-external-apps` error | Set the property in step 2 and run `termux-reload-settings` |
| Connection stays on "reconnecting" | Check internet, open NEXORA once, check battery setting |
| "Pairing expired" | Create a new pairing code and pair the phone again |
| Commands stay "pending" | The phone is offline or the service is stopped; open NEXORA |
