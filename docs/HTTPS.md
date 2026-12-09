# Encryption – HTTPS for every counter and phone

Everything that moves between a browser and the billing server – passwords, bills, customer mobiles and PAN,
seller photos, ID details, signatures, attendance selfies and locations – must travel **encrypted**.
That is what `https://` does. Over plain `http://192.168.x.x:3000` anyone on the shop Wi-Fi could read it.

Once HTTPS is on:

- the browser shows a padlock and the address starts with `https://`;
- the server **refuses unencrypted connections** from other computers (`FORCE_HTTPS=true`);
- the sign-in cookie is marked *Secure* (never sent over plain http) and browsers are told to always use https (HSTS);
- phones can use GPS and the camera for **attendance**, and counters get the live webcam preview for seller photos;
- **Login activity** (owner) shows a green *Connection encrypted* line, or warns if any sign-in still came over plain http.

Plain `http://localhost:3000` keeps working **on the server PC itself**, because that traffic never leaves the machine.

---

## Option A – Docker (already included)

`docker compose up -d --build` starts **Caddy** in front of the app. Only Caddy is reachable from the shop
network (ports 80 and 443). The app and the database are not.

1. Give the server PC a fixed IP address on the router (for example `192.168.1.20`).
2. In `.env` set `SHOP_HOST=192.168.1.20` (or your domain name – see Option C) and a `BACKUP_PASSWORD`.
3. `docker compose up -d --build`
4. Copy Caddy's root certificate out once:
   `docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./kanaga-root.crt`
5. Install `kanaga-root.crt` on every counter computer and phone (see *Install the certificate* below).
6. Open **`https://192.168.1.20`** everywhere and bookmark it.

## Option B – Windows server without Docker

1. Give the server PC a fixed IP address on the router (for example `192.168.1.20`).
2. Download **Caddy for Windows** (<https://caddyserver.com/download>), rename it to `caddy.exe` and put it in
   `C:\KanagaBilling\caddy\`.
3. In the same folder create a file named `Caddyfile` (no extension):

   ```
   https://192.168.1.20 {
       tls internal
       reverse_proxy localhost:3000
   }
   ```

4. Open Command Prompt **as Administrator** in that folder and run `caddy run` once. The first time it asks to
   install its certificate on this PC – allow it. Later, start it at boot with Task Scheduler
   (*At startup* → `C:\KanagaBilling\caddy\caddy.exe run --config C:\KanagaBilling\caddy\Caddyfile`).
5. In `server\.env` set:

   ```
   FORCE_HTTPS=true
   COOKIE_SECURE=true
   TRUST_PROXY=loopback
   ```

   and restart the billing server.
6. Firewall: open 443 and close 3000 to the network:

   ```
   netsh advfirewall firewall add rule name="Kanaga Billing HTTPS" dir=in action=allow protocol=TCP localport=443
   netsh advfirewall firewall delete rule name="Kanaga Billing"
   ```

7. The root certificate is `%AppData%\Caddy\pki\authorities\local\root.crt`. Install it on every other counter
   and phone (below), then open **`https://192.168.1.20`** everywhere.

## Option C – a real domain name (no certificate to install)

If the shop has a domain such as `kanagajewellers.in`, point `billing.kanagajewellers.in` to the server, remove
the `tls internal` line from the Caddyfile (`deploy/Caddyfile` for Docker) and use the name as `SHOP_HOST`.
Caddy fetches a free Let's Encrypt certificate automatically, so nothing needs installing on the devices.
This needs port 443 reachable from the internet (router port-forward) or a tunnel (for example Cloudflare
Tunnel). The app is then reachable from outside the shop, so keep strong passwords; attendance is still
accepted only inside the shop circle.

## Option D – a hosting service (Render, Railway, Fly, Vercel …)

These already serve the app on `https://`. In the service's environment settings put `FORCE_HTTPS=true`,
`COOKIE_SECURE=true` and **`TRUST_PROXY=true`** (their HTTPS proxy sits in front of the app). Nothing needs installing
on the phones. Keep `DB_TIMEZONE=Asia/Kolkata` so attendance and day totals use Indian time.

---

## Install the certificate (Options A and B)

Caddy acts as the shop's own small certificate authority. Each device must trust it once:

- **Windows counters:** double-click `kanaga-root.crt` → *Install Certificate* → *Local Machine* →
  *Place all certificates in the following store* → **Trusted Root Certification Authorities** → Finish.
  Restart Chrome/Edge.
- **Android:** *Settings → Security → Encryption & credentials → Install a certificate → CA certificate*.
- **iPhone:** open the file (AirDrop/WhatsApp to yourself), *Settings → Profile Downloaded → Install*, then
  *Settings → General → About → Certificate Trust Settings* and switch it on.

If a device shows *Your connection is not private*, the certificate is not installed on that device yet.
Do **not** tell staff to click "Proceed anyway" – fix the certificate instead.

## Check it

Sign in as the owner on a counter and open **Login activity**. It should say **Connection encrypted**.
If it says *Encryption needs attention*, it lists what is still missing.

---

## Data stored on the server

HTTPS protects data on the way. For data **at rest**:

- **Turn on BitLocker** for the server PC's drive (*Settings → Privacy & security → Device encryption*, or
  *Control Panel → BitLocker Drive Encryption* on Windows Pro). If the server PC or its disk is stolen, the
  database cannot be read. Save the recovery key away from the shop. On Linux, use full-disk encryption (LUKS).
- **Backups are encrypted** (AES-256-GCM) with `BACKUP_PASSWORD` by `scripts/backup.sh` /
  `scripts\backup-windows.bat`, so a lost pen drive or a cloud folder does not expose customer data.
  Restore with `scripts\restore-windows.bat <file>.dump.enc` (or the command at the top of `scripts/backup.sh`).
  **Without the password a backup cannot be restored** – write it down and keep it with `SEAL_KEY`.
- Excel/PDF downloads from **Backup & data** are normal files (so they open in Excel and any PDF reader).
  They need the owner's password to create and are logged in the audit log. Keep them on the BitLocker drive
  or an encrypted pen drive, and delete copies you no longer need.
- The database itself is never exposed to the network: in Docker it has no published port; on Windows,
  PostgreSQL listens on `localhost` only by default – keep it that way.

---

## Attendance after HTTPS works

1. Owner: **Attendance → Settings** → stand inside the shop → **Use my current location** → **Save**.
   Check the point with *Check this point on the map*.
2. Choose the radius (50–100 m suits most shops) and the GPS accuracy limit (±50 m is a good start).
3. Turn on **Selfie required** if you want a live photo at every check-in.
4. Each employee: allow **Location** (and **Camera** if selfies are on) when the phone asks.
   On Android, keep *Google Location Accuracy* on for faster, more accurate readings indoors.

If a staff member is refused, **Attendance → Daily → Refused attempts** shows the reason, the distance from
the shop and a map link.
