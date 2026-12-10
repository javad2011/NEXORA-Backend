# NEXORA Installation

## Android application

1. Install `NEXORA.apk` on the device.
2. Open NEXORA.
3. Enter the NEXORA server URL (for example `https://nexora-backend-gc8v.onrender.com`).
4. Enter the pairing code created in the web dashboard.
5. Enter a device name and tap "Register device".

After registration the app starts a foreground service. It sends a heartbeat every 30 seconds with battery, charging, and network status.

### Permissions

- Internet access: talks to the NEXORA server.
- Network state: detects connectivity changes.
- Foreground service: keeps heartbeats running.
- Notifications: shows the running service notification.
- Receive boot completed: restarts the service after a reboot, subject to Android restrictions.

NEXORA does not read SMS, contacts, or location. It does not collect private messages.

### Background execution

Android may stop the service under battery restrictions. Open Android settings and disable battery optimization for NEXORA if you need continuous monitoring. Reboot recovery only works where Android permits it.

## Web dashboard

URL: https://nexora-backend-gc8v.onrender.com/dashboard/

Sign in with the owner account. There is no public registration.

## Backend

Hosted on Render. Health check: `/ready`. Database migrations run automatically on startup.
