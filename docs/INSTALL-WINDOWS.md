# Installing on a Windows shop server (without Docker)

One computer acts as the **server**. It can also be used as a counter. Other counter computers only need a browser (Chrome or Edge).

## 1. Install the software (once)

1. **PostgreSQL 16** – download the Windows installer from postgresql.org. During setup choose a password for the `postgres` user and keep port `5432`.
2. **Node.js 22 LTS** – download the Windows installer from nodejs.org (it includes `npm`).

## 2. Create the database

Open **SQL Shell (psql)** from the Start menu, sign in as `postgres`, and run (choose your own password):

```sql
CREATE ROLE kanaga LOGIN PASSWORD 'choose-a-strong-password';
CREATE DATABASE kanaga_billing OWNER kanaga;
ALTER DATABASE kanaga_billing SET timezone TO 'Asia/Kolkata';
```

## 3. Configure the server

1. Unzip the project to `C:\KanagaBilling`.
2. In `C:\KanagaBilling\server`, copy `.env.example` to `.env` and open it in Notepad.
3. Set `DATABASE_URL=postgres://kanaga:choose-a-strong-password@localhost:5432/kanaga_billing`
4. Set `SEAL_KEY` to a long random value. Generate it with this command in Command Prompt:
   `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
5. Write `SEAL_KEY` down and keep it safe. **Never change it after go-live.**
6. Set `BACKUP_PASSWORD` to a long password of your own (at least 12 characters). It encrypts the daily backups.
   Write it down too – without it a backup cannot be restored.
7. Turn on **BitLocker** for the server PC's drive so the database is encrypted on disk (see [HTTPS.md](HTTPS.md#data-stored-on-the-server)).

## 4. Start it

Double-click `scripts\start-windows.bat`. The first start installs packages and builds the app, which takes a few minutes and needs internet. Later starts take a few seconds.
The database tables are created automatically.

The first time, the server window shows **FIRST-TIME SETUP CODE: XXXXXXXX**. Open `http://localhost:3000`, enter that code on the setup screen, and create the owner login. Then add staff logins from **Staff logins**.

## 5. Use it from other counters

1. Find the server's IP address: run `ipconfig` and note the IPv4 address, e.g. `192.168.1.20`.
2. Allow port 3000 in Windows Firewall:
   `netsh advfirewall firewall add rule name="Kanaga Billing" dir=in action=allow protocol=TCP localport=3000`
3. Give the server a fixed IP address in your router so the address doesn't change.
4. **Turn on HTTPS** so everything between the counters and the server is encrypted: follow
   **[HTTPS.md](HTTPS.md) – Option B** (about 15 minutes). Then open `https://192.168.1.20` on each counter and phone and bookmark it.
   Until then counters can use `http://192.168.1.20:3000`, but that connection is **not encrypted** and the sign-in page says so.

## 6. Start automatically when the server boots

Task Scheduler → Create Task → Trigger: *At startup* → Action: start `C:\KanagaBilling\scripts\start-windows.bat` → tick *Run whether user is logged on or not*.

## 7. Daily backup

Task Scheduler → Create Task → Trigger: *Daily, 9:00 PM* → Action: `C:\KanagaBilling\scripts\backup-windows.bat`.
To let it run without asking for a password, create `%APPDATA%\postgresql\pgpass.conf` containing:
`localhost:5432:kanaga_billing:kanaga:choose-a-strong-password`
Backups are saved **encrypted** (`.dump.enc`, AES-256) with `BACKUP_PASSWORD` from `server\.env`.
Copy the `backups` folder to a pen drive or cloud folder every week.
To restore: stop the server window, then run `scripts\restore-windows.bat backups\<file>.dump.enc`.

## Updating to a new version

Stop the server window, replace the project files (keep `server\.env`), delete the `server\dist` and `client\dist` folders, then start again. New database migrations apply automatically.

## Staff attendance on phones

Attendance needs `https://`, because phones share GPS and the camera only with secure pages.
Once **[HTTPS.md](HTTPS.md)** is done for the counters, phones work too; then set the shop
location under **Attendance → Settings**.

## Tag printer and scanners (inventory)

### TVS LP 46 Neo (or another tag printer) – one-click printing

1. **Driver.** Install the printer's Windows driver (from the TVS website or the CD that came with the printer). The printer then shows in *Settings → Printers & scanners*. Note its exact name, for example `TVS LP 46 NEO`.
2. **Where is it plugged in?**
   - *Into the server computer* (the PC that runs the billing server): nothing more to do.
   - *Into another computer* (for example the inventory desk): on that computer open the printer's properties → *Sharing* → tick *Share this printer* and give a short share name such as `TVSTAG`. Its address is then `\\INVENTORY-PC\TVSTAG` (use that computer's name).
   - *On the network* (printers with a LAN port): give it a fixed IP address, for example `192.168.1.50`.
3. **In the billing software** sign in as the owner → *Tag printer*:
   - *Tag type*: choose your tag, or *Custom size* and type the full length, height and tail length measured with a ruler.
   - *How is the tag printer connected?* → *Printer on the server computer (USB)* → *Find printers* → pick it (or type `\\INVENTORY-PC\TVSTAG`), or *Network printer* → the IP address and port 9100.
   - *Printer language*: **ZPL** for the TVS LP 46 Neo. *Resolution*: 203 dpi. *Tag roll has*: gaps between tags.
   - *Save settings*, then **Print test tag**.
4. **Check the test tag.** The thin frames must sit inside the flag. If they are off, move the print with the arrows (0.5 mm steps left/right, 0.25 mm up/down), save, and test again. If the tail ends up on the wrong side, tick *Print upside down*. Too faint or smudged: change *Darkness* (12–18 suits most thermal-transfer ribbons).
5. **New roll of tags:** press **Measure tags** once – the printer feeds a few tags and learns their length.
6. **If the test tag prints rows of text or codes instead of a tag**, the printer is not in ZPL mode: choose **TSPL** under *Printer language* and test again, or set the printer's command set to ZPL (BPLZ) with the TVS / SNBC printer utility.

From then on *Print tags* (after a stock entry, in *Products & tags* or on a scanned piece) prints straight to the tag printer. The PDF options stay available for any other printer.

The heading over the barcode is the shop name with the supplier's tag code – **KANAGA-A1** for the second supplier whose name starts with A. Each supplier's code is on the *Suppliers* page; untick *Supplier code* under *What is printed* to print the shop name alone.

**Without connecting the printer to the server:** choose *Jewellery tag PDF* when printing. In the PDF print window choose the tag printer, a paper size equal to your tag (create it in the driver: *Printing preferences → Page setup → New*) and **Actual size / 100 %** (not *Fit*).

### Scanners and the phone camera

- **Barcode scanner:** plug in a USB scanner (or pair a Bluetooth one). It works like a keyboard – click in the scan box and scan. It must read **Code 128** and send **Enter** after the code (the usual factory setting).
- **RFID reader:** use a UHF desktop reader in **keyboard (HID) output** mode, so it types the tag ID and Enter. Hold the RFID tag at the reader while the cursor is in the RFID box (inward entry, *RFID* button) or in a scan box.
- **Phone camera:** open the `https://` address on the phone (Android or iPhone, any browser) and press *Camera* in a scan box. Hold the phone about 10 cm from the tag with the barcode across the frame; use 2× if the barcode looks small. The camera works only on the secure https address – see [HTTPS.md](HTTPS.md).
