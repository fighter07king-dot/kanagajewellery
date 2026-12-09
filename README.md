# Kanaga Jewellers – Billing System

Multi-counter billing software for a jewellery shop. **NestJS (TypeScript) API + PostgreSQL + React (TypeScript)**.
All counters open the same web address on the shop network; all data lives in one PostgreSQL database on the shop server.

```
 Inventory desk  ──┐                         ┌── PostgreSQL 16
 Pricing counter ──┤                         │   (rules, locks, seals, audit)
 Cashier counter ──┼── http://server:3000 ── NestJS API
 Owner / Admin  ───┘        React app        └── PDF bills and jewellery tags (pdf-lib, no internet needed)
```

## What's new in v2.2 – supplier code on tags, categories & types, stock never deleted

- **Supplier code on every tag.** Each supplier gets a code from the first letter of the name: the first “A” supplier is **A**, the next **A1**, then **A2** … (Abdul → A, Akhil → A1, Akhila → A2; “M/s” is skipped). The tag prints it after the shop name: **KANAGA-A1**. The code is given automatically when the supplier is added (also when a new name is typed in a stock entry), can be changed until their first piece comes in, and is fixed after that because it is on the tags. *Tag printer → What is printed → Supplier code* turns it off.
- **Categories & types** page (inventory and owner): add, rename and switch off categories – each with the 2–3 letter code that starts its tag numbers (Toe ring TR → TR00001) – and the types under them (Ring: Ladies ring, Gents ring, Baby ring …). When a category has types, every new piece of it needs a type; the name of the piece defaults to the type. Lists, scans, the stock CSV and the Excel backup show the category and type.
- **Stock is never deleted.** Pieces, tag numbers, stock entries, suppliers, categories and types stay even when an admin deletes “everything” (sales, customers, rates …); the database itself refuses deletes on these tables. A piece entered by mistake or sent back is **withdrawn** with a reason (its RFID tag is freed) and can be **brought back**. Stock-entry numbers continue even when bill numbering is restarted.
- **Owner approval when tag charges are lowered.** If a pricing employee lowers the VA %, making charge or stone value set on a piece's tag, the estimate goes to the owner first (new switch, on by default). The owner sees “Below tag charges” and what was lowered. The normal-discount switch is now on by default too, so every discount or round-off from pricing is approved first unless the owner switches it off.
- Deleting data still needs **every active admin** to approve (one or more admins).
- Database update `014_codes_categories_keep_stock.sql` (applies by itself at start-up). Existing suppliers get their codes in the order they were added.

## What's new in v2.1 – suppliers, TVS tag printer, phone scanning, discount approvals

- **Suppliers list.** Every stock entry and every piece keeps its supplier / karigar; the supplier shows whenever a tag is scanned or looked up. *Suppliers* page with pieces in stock, sold and past stock entries.
- **Tags for the rat-tail tag, printed straight to the TVS LP 46 Neo** (or any ZPL / TSPL tag printer) – one click, no driver page settings. *Tag printer* page: tag shape and size (rat-tail, dumbbell, label), what is printed, live preview, test tag, position adjustment, "measure tags" after a new roll. A PDF of the same tags is still there for any printer.
- **Phone-camera scanning on every phone** – iPhone, Android, any browser – with the software's own barcode reader (plus RFID readers and barcode guns as before).
- **Print slip** on every scan: the piece and its price at today's rate on an 80 mm slip.
- **Owner approval for the Non-GST discount** given by pricing, with an **on/off switch** for the owner (Approvals and Settings). A second switch can do the same for the normal discount. The owner can change the discount while approving.
- Database update `013_suppliers_tags_approvals.sql` (applies by itself at start-up). Existing suppliers are made from past stock entries.

## What's new in v2.0 – stock, tags and scanning

- **Inventory manager login** (new *Inventory* counter) with its own pages: *Stock inward*, *Products & tags*, *Scan & price*.
- Every piece that comes in is entered once – product type, weights, stone, VA, making (per piece or per gram), size, HUID, **RFID tag ID** – and gets a **tag number** (`RG00001` …).
- **Tag printing** with a barcode: 95 × 12 mm jewellery tags, 50 × 25 mm labels or A4 label sheets.
- **Scan & price** for the pricing counter: barcode scanner, RFID reader or phone camera → the piece and its price at today's rate (GST and Non-GST) → *Add to estimate*.
- Estimates by scanning; VA, making and stone value come from the tag.
- **Non-GST extra discount / round-off** set at pricing (round down to ₹10 / ₹100 / ₹500 / ₹1,000); the cashier sees both totals.
- Backups (Excel / PDF) include stock inward and all the new piece details. Database update: `012_inventory.sql` (applies by itself at start-up).

## Quick start (Windows, for testing)

1. Install **PostgreSQL 16** and **Node.js 22 LTS**.
2. Open **SQL Shell (psql)**, sign in as `postgres`, and run the three lines in `database/create-database.sql`.
3. In the `server` folder copy `.env.example` to `.env` and fill in `DATABASE_URL` (the password from step 2, `Kanaga2026` unless you changed it), `SEAL_KEY` and `BACKUP_PASSWORD` – see [docs/INSTALL-WINDOWS.md](docs/INSTALL-WINDOWS.md) step 3.
4. Double-click **`scripts\start-windows.bat`**. The first start installs and builds everything (needs internet, a few minutes). Then open **http://localhost:3000**.
   *(For development instead: terminal 1 `cd server` → `npm install` → `npm run dev`; terminal 2 `cd client` → `npm install` → `npm run dev` → http://localhost:5173.)*
5. The first time, the server window prints a **setup code**. Enter it on the setup screen to create the owner login. There are no built-in usernames or passwords.
6. As the owner, set today’s rates and add a login for each staff member under **Staff logins** (choose *Inventory manager* for the person who brings stock in and prints tags).

The `.env` in the project root is only for Docker.

## Counters (role logins)

| Counter | What they do |
|---|---|
| **Admin (Owner)** – one or more | Morning board rates, approving or changing special rates, discounts, round-offs and charges lowered below the tag (switches decide which need approval), pricing estimates directly, dashboard, login activity, daily gold/silver rates, stock inward, products & tags, scan & price, staff logins, GST & sales reports, CSV exports, day book, audit log, shop details |
| **Inventory manager** – one or more | Keeps the *Categories & types* list. Enters the jewellery that comes into the shop (*Stock inward*): supplier, category and type, weights, stone, VA, making, size, HUID and the RFID tag ID of every piece → each piece gets a **tag number** → **prints the tags** on the tag printer → links RFID tags. Sees *Products & tags*, *Categories & types*, *Suppliers*, *Scan & price*, *Tag printer*, today's rates and own attendance only – no bills, estimates, customers or reports. |
| **Pricing** | **Scans the tag** (barcode scanner, RFID reader or phone camera) to see the piece and its price, adds it to the estimate, or weighs and prices loose items → sends the estimate to the cashier. Can ask for a special rate per gram, which goes to the owner for approval first. Revises estimates that are sent back. **Buys old gold:** takes the seller’s photo, records the ID, tests and weighs the items and fixes the buying price → sends it to the cashier |
| **Cashier** | Reviews and **approves** or sends back estimates → chooses **GST bill or Non-GST bill** → collects payment (cash / UPI / card / bank, split allowed) → prints the **locked bill**. **Approves old gold** after checking the photo, ID and seller history, takes the seller’s signature and **pays** → sealed voucher. Day book (cash and grams) and cash drawer |
| **Attendance (salespeople & staff)** | **Each employee has their own login**, only for attendance. Owner: *Staff logins → Add salespeople* creates many at once (name, mobile, designation) and prints **login slips** with a username and temporary password for each person; they set their own password at first sign-in. The employee opens the app on their phone, presses **Check in** inside the shop (GPS location, optional selfie) and **Check out** when leaving. They cannot see bills, prices or reports. Pricing and cashier staff also get *My attendance* in their menu. |

## The billing workflow

1. **Pricing** enters the customer (mobile number first – returning customers fill in automatically) and items: **scanned tags** (or chosen from stock), or typed in with gross/stone weight, VA %, making, stone charges and HUID; then the discount, and for a Non-GST bill an optional extra discount / round-off (see *Stock, tags and scanning* below).
2. The **server prices every line** from the owner's morning board rate. The browser cannot send a total.
   - **Special rate:** the pricing employee may type a different rate per gram for an item and must give a reason. The estimate then goes to the **owner** first (*Price approvals*). The owner sees the board rate, the asked rate and the money difference, and can **approve**, **type their own rate and approve**, or **send it back**. Only then does it reach the cashier.
   - The **owner can also price estimates** (*New estimate*). Rates the owner types apply directly, without a second approval.
   - A special rate must stay between half and double the board rate. The bill prints the applied rate with * and the board rate of the day, and the history shows who approved it.
3. **Cashier approves** (or sends back with a reason). *Maker-checker:* the person who priced an estimate can never approve it.
4. **Cashier chooses the bill type and collects payment.**
   - **GST bill** – tax invoice `INV/26-27/0001` with CGST + SGST, as before.
   - **Non-GST bill** – sales bill `NGB/26-27/0001` with no GST lines and no GSTIN printed. Amount = gross − discount − the Non-GST extra discount set at pricing, rounded.
   - Both totals are shown side by side; the bill is created only when the payments add up exactly to the chosen total. GST reports and GST CSV use GST bills only; Non-GST bills are listed separately. *Confirm Non-GST billing with your auditor.*
5. The bill is **sealed and locked** in the database and the A4 PDF opens for printing. The first print says *Original*, every later print says *Duplicate*.

## Stock, tags and scanning (inventory → pricing → cashier)

```
 Stock comes in ──► Inventory: Stock inward ──► tag number + printed tag (+ RFID) ──► piece goes to the counter
 Customer picks ──► Pricing: scan tag / RFID ──► price at today's rate ──► estimate (discount / Non-GST round-off) ──► Cashier bills it
```

**1. Stock inward (inventory manager or owner).** *Stock inward → New stock entry*: who brought it (pick the supplier / karigar from the list as you type, or type a new name – it is added to the *Suppliers* list), their bill or challan number, date and a note, then one card per piece:

| Field | Notes |
|---|---|
| Category | Ring (RG), Chain (CH), Bangle (BG), Necklace (NK), Earrings (ER), Pendant (PD), Bracelet (BR), Mangalsutra (MS), Haram (HR), Anklet (AN), Nose pin (NP), Coin (CN), Silver article (SV), Other (OT), and any added under *Categories & types*. The tag number is made from its code. |
| Type | The types added under the category (Ladies ring, Gents ring …); needed when the category has types |
| Name / design, purity | e.g. *Ladies stone ring*, 22K · 916 (blank name = the type, else the category) |
| Gross, stone and net weight | net = gross − stone, worked out on screen and in the database (3 decimals) |
| Stone type, pieces, value | e.g. CZ · 12 pc · ₹300 |
| VA % and making | making **per piece** (₹450) or **per gram** (₹60/g × net weight) |
| Size, HUID, RFID tag ID, note | HUID must be unique among pieces in stock; RFID is optional |

*Copy as next piece* repeats the category, type, purity, stone, VA and making – only the new weight is typed. Saving gives every piece its **tag number** – `RG00001`, `RG00002`, `CH00001` … – and the entry a number `INW/26-27/0001`. The whole entry is saved or nothing is (a mistake in piece 7 of 20 saves nothing and uses no tag numbers). *Stock inward history* lists every entry with pieces, gross weight and gold / silver net weight, and reprints its tags.

**2. Print the tags.** Right after saving (or from *Products & tags* / *Scan & price*) press *Print tags*. The list next to the button says where they go:

- **Tag printer** – straight to the TVS LP 46 Neo (or another ZPL / TSPL tag printer) connected to the server, in one click. Set it up once under **Tag printer** (owner); see *Tag printer* below.
- **Jewellery tag PDF** – the same tags at the exact tag size, for printing from the browser through the printer's Windows driver (print at 100 %).
- **Label 50 × 25 mm PDF** and **A4 sheet · 21 labels PDF** (63.5 × 38.1 mm, e.g. Avery L7160) for ordinary label or office printers.

Each tag has the shop name with the **supplier code** (KANAGA-A1), a **Code 128 barcode** of the tag number, the tag number, item and purity, gross and net weight, stone, size and HUID. VA and making are printed only if *Show VA & making* is ticked, because customers see the tag. Every print is counted; *Products & tags* marks pieces whose tag was never printed (*Select … with tag not printed* selects them all for one print).

**Tag printer (owner sets up, inventory uses).** The *Tag printer* page holds:

| Setting | |
|---|---|
| Tag type | Rat-tail 66 × 10 mm (flag folded in half, or left flat), rat-tail 75 × 12 mm, dumbbell 95 × 12 mm, sticker label 50 × 25 mm, or any custom size: full length, height, tail length, which side the tail comes out, gap between tags. |
| What is printed | shop name, supplier code, item, purity, weights, stone, size, HUID, VA, making; text size; which half carries the barcode. |
| Printer | *PDF from the browser*, *Printer on the server computer (USB)* – the Windows printer name, or `\\PC\SHARE` for a printer shared from another computer – or *Network printer* (IP address, port 9100). Language **ZPL** (TVS LP 46 Neo / Dlite, Zebra) or **TSPL** (TSC, TVS LP 46 Lite / Plus), 203 or 300 dpi, darkness, speed, copies. |
| Position | left/right and up/down in small steps, and *print upside down*, to put the print exactly on the tag. |

The preview on the right is exactly what the printer gets – the same picture goes to the printer, into the PDF and to the screen. *Print test tag* prints thin frames around the printable area; *Measure tags* makes the printer feed and measure the tags after a new roll. Only the owner can change how the printer is connected; the inventory manager can change the tag, the text, darkness and position. Steps for the TVS LP 46 Neo are in [docs/INSTALL-WINDOWS.md](docs/INSTALL-WINDOWS.md#tag-printer-and-scanners-inventory).

On a rat-tail tag folded in half each half is about 21 mm wide, so the barcode bars are one printer dot (0.125 mm) wide at 203 dpi. Barcode guns read this; for the phone camera hold the phone about 10 cm away or use 2× zoom. Every tag was checked by reading the barcode back from the printer data.

**3. RFID.** Type or read the RFID tag ID into the piece while entering it (the reader types it and presses Enter, which moves to the next piece), or link it later: *Products & tags → RFID*, or *Scan & price → RFID*. The ID is stored on the piece (`products.rfid`); one RFID tag belongs to one piece only, and colons, spaces and small letters sent by some readers are cleaned. The software reads the ID that is already in the tag – it does not write to RFID tags.

**4. Scan & price (pricing, owner, inventory; the cashier has *Scan a tag*).** Scan the tag with:

- a **USB or Bluetooth barcode scanner** (any 1D scanner that reads Code 128 in keyboard mode with Enter at the end – the usual factory setting),
- a **UHF RFID desktop reader** in keyboard-output mode (it types the tag ID and Enter),
- the **phone camera** – *Camera* button, on any phone and browser (iPhone Safari too): the software reads the barcode itself, and uses the phone's built-in reader where there is one. Needs the `https://` address ([docs/HTTPS.md](docs/HTTPS.md)). Zoom (1×, 2×, 3×) and light buttons appear when the phone allows them,
- or type the tag number.

The piece is found by its tag number, RFID ID or HUID and shown with every detail – supplier and tag code, category and type, purity, weights, stone, VA, making, size, HUID – and its **price at today's board rate**: metal (net weight × rate) + VA + making + stone = amount before GST, the **GST bill** total and the **Non-GST bill** total. A sold, withdrawn or reserved piece is shown as such. Pricing presses **Add to estimate**. **Print slip** prints the piece and its price on an 80 mm slip (receipt printer or any printer); it is not a bill.

**5. Estimate.** On *New estimate* the scan box adds a piece in one step: weights and purity come from the tag and cannot be changed; VA, making (per-gram making × net weight) and stone value are filled in from the tag and can still be changed by the pricing person (a special rate still goes to the owner). Scanning the same piece twice, or a sold / reserved piece, is refused. Once sent, the piece is **reserved**; when billed it is **sold**; if the estimate is sent back it returns to stock.

**6. Discounts and the owner's approval.** *Discount* applies to both the GST and the Non-GST bill. Under **If billed as Non-GST** the pricing person can give an **extra discount / round-off** for the Non-GST bill only – type it, or press *Round down to ₹10 / ₹100 / ₹500 / ₹1,000* (e.g. ₹1,71,406.12 → ₹1,71,400). The cashier sees both totals and *₹… off* on the Non-GST choice; the Non-GST bill shows the total discount. The extra discount is locked with the price when the estimate is sent, and the database works out the Non-GST total itself at billing.

When the owner's switch **Non-GST discount needs my approval** is **on** (the default), an estimate with a Non-GST discount from a pricing employee goes to the owner first (*Price approvals*), then to the cashier. The owner can approve it, change the discount, or send it back. When the switch is **off**, it goes straight to the cashier. A second switch, **Discount on GST bills also needs my approval**, does the same for the normal discount or round-off (on by default). A third, **Lowering VA, making or stone below the tag needs my approval** (on by default), catches a lower VA %, making charge or stone value than the piece's tag – the estimate shows *Tag 12%* under the changed value, and the owner sees *Below tag charges* and exactly what was lowered. The switches are on the *Price approvals* page and under *Settings*; an admin's own estimates never wait. The database applies the rule, so it cannot be skipped from the screen.

**Rules in the database.** A tag number never changes; a piece's details can be corrected only while it is in stock (locked once reserved, sold or withdrawn); **nothing in stock is ever deleted** – a wrong piece is withdrawn with a reason and can be brought back, and the database refuses deletes on pieces, stock entries, suppliers, categories, types and tag counters; a supplier's tag code is fixed once they have a piece; RFID IDs are unique; the inventory login cannot open bills, estimates, dues, customers or reports (the server refuses, not just the menu). Stock inward, corrections, RFID links, withdrawals, categories, types and supplier changes are in the audit log. *Products & tags → Export* gives the stock in hand as a CSV for Excel.

## Credit sales – part of the bill paid later (cashier asks → admin approves)

Example: a ₹20,000 bill, ₹12,000 paid today, **₹8,000 pending** to be paid within 1 month.

1. **Cashier** – *Billing queue → Collect payment* → **Customer will pay part later?** Choose GST / Non-GST, enter the amount **paid now** (0 is allowed), the period (**days or months**, quick buttons 15 days … 6 months; the due date is shown) and a reason. *Ask admin to approve.* If the customer already owes on other bills, that is shown in red.
2. **Admin** – *Pending dues → Approvals* (badge in the menu): sees the bill, paid now, pending, due date, reason and the customer's other dues → **Approve** (optional note) or **Reject** (reason required). The person who asked can never approve it; an admin who asks needs another admin.
3. **Cashier** – opens *Collect payment* again: the approval is shown and the amount is filled in. At least the approved amount must be paid now; the pending part can never be more than approved and the bill type must match. *Generate bill · ₹8,000 pending.* The bill PDF shows *Paid at billing* and a framed **Balance pending … to be paid on or before …**, approved by whom, and the customer's signature line “I agree to pay …”.
4. **Later payments** – *Pending dues → Pending / Overdue* → **Receive** (cash / UPI / card / bank transfer, part or full). Each payment is a numbered, **sealed receipt** (`RCP/26-27/0001`, PDF with balance before and after). *History* shows the approval, the payment at billing and every receipt. **Remind** opens WhatsApp with a ready message (balance, bill, due date).

| Rule | How it is enforced (in the database) |
|---|---|
| No credit without approval | A bill can be less than fully paid only with an *approved* request for that estimate, bill type and amount. |
| Maker–checker | The admin who approves must be a different person from the one who asked. |
| Limits | Due date after today and at most `credit_max_days` (default 365) away; paid now less than the bill. |
| Balance | Always bill pending − receipts; a receipt can't be more than the balance; no receipt on a fully paid bill. |
| Sec 269ST | Cash for one sale – at billing **plus all later receipts** – stays under ₹2 lakh. |
| Locked | Requests can't be edited (only approved / rejected / cancelled); bills and receipts can't be changed or deleted; the pending amount and due date are part of the bill's seal. If an approved estimate is sent back or revised, its request is cancelled automatically. |
| GST | GST is charged on the full bill at the time of sale, as the law requires. |

**Totals.** The **day book** shows each sale at the amount actually received, the amount given on credit, **dues received** as separate entries, and includes them in money by mode and in the cash drawer. The **dashboard** shows pending dues, overdue amount and requests waiting. *Sales bills* show a *₹… pending* chip; the CSV of dues and both backups (Excel sheets *Dues received*, *Credit approvals*; PDF sections) include everything.

## Old gold purchase (pricing prices → cashier approves and pays)

```
 Pricing ── photo + ID + items + price ──▶ Awaiting cashier ──▶ Approved ──▶ Paid (sealed voucher)
                                              │                    │
                                              └──── Sent back ◀────┘   (pricing re-prices; or Cancel)
```

1. **Pricing counter – Buy old gold.** Seller name, mobile, ID proof (Aadhaar / PAN / Voter ID / Driving Licence / Passport), address.
   - **Seller’s photo is required**, taken with the computer’s webcam or the phone/tablet camera (*Open camera*), or uploaded. An ID card photo is optional.
   - Items with gross weight, less weight and touch % → fine weight.
   - **Buying price:** the owner’s board buying rate is filled in. The pricing employee may change it between 70% and 105% of the board rate, and must give a reason. The cashier sees the board rate, the changed rate and the reason.
   - **Seller check** runs as the details are typed and again when the cashier opens the quote:
     - ⛔ the same ID number was used before under a different name
     - ⚠ the same mobile was used before with a different ID
     - ⚠ 3 or more sales in the last 30 days (with grams and rupees)
     - ⚠ another open quote for the same seller
     - ℹ first-time seller / how many times sold before
2. **Cashier – Old gold – approve & pay.** Sees the photo (tap to enlarge), ID, items, rate and seller check. Must tick *“I have seen the seller in person, the photo matches, and I checked the original ID”* to approve, or sends it back with a reason. The person who priced it can never approve or pay it (maker-checker, enforced in the database). Quotes must be approved and paid on the day they were priced.
3. **Payment.** The declaration (amount in words) is read out, the seller ticks agreement and **signs on screen**, the cashier picks UPI / bank / cheque / cash (with reference), and the **voucher is created and sealed**. It carries the seller’s photo, signature, who priced, who approved and who paid. A quote can be paid only once.
4. A seller who walks away: **Cancel** (pricing for their own quotes, cashier or owner) with a reason. Nothing is deleted.

Aadhaar numbers are shown and printed as `XXXX XXXX 1234` everywhere (screens, lists, voucher, declaration). The full number is kept only for matching repeat sellers.

**Camera note:** browsers allow the live camera preview only on HTTPS or on the server PC itself (`http://localhost:3000`). On other counters over plain `http://`, *Open camera* opens the phone/tablet camera app instead, or use *Upload photo*. With HTTPS on (recommended for every counter, see [docs/HTTPS.md](docs/HTTPS.md)) every counter gets the live webcam preview.

## Protection built into the database (not just the screens)

- **Bills, bill lines, payments, vouchers, voucher lines and the audit log cannot be updated, deleted or truncated** – PostgreSQL triggers refuse it, even for the admin or someone with direct database access through the app's login.
- **Estimates:** price is locked once sent. Only a sent-back estimate can be revised, and only by the person who priced it (or admin). Status can only move pending → approved/sent back → billed.
- **Seal:** every bill and voucher stores a keyed SHA-256 seal of its contents (and the signature image). The bill screen shows *verified* or *seal broken*.
- **Exact money:** all amounts are `numeric(14,2)` and weights `numeric(10,3)` – no floating-point rounding.
- **Indian tax checks:** PAN required for bills ≥ ₹2 lakh. Cash ≥ ₹2 lakh on one bill blocked (Sec 269ST). Warning for old gold cash payouts > ₹10,000 (Sec 40A(3)). *Confirm these rules with your auditor.*
- **Numbering:** `INV/26-27/0001`, `PV/26-27/0001`, `EST/26-27/0001`, stock inward `INW/26-27/0001`. Numbering restarts every financial year (April) and is gap-safe under concurrent counters. Tag numbers (`RG00001` …) run on per product type and never repeat.
- **Stock:** tag numbers never change; piece details lock once the piece is on an estimate; RFID IDs are unique; pieces, stock entries, suppliers, categories and types can never be deleted (withdraw a piece instead).
- **Logins:** see the Security section below.
- **Audit log** of every sign-in, estimate, approval, bill, voucher, rate change, user change and setting change.

## Reports

- **Dashboard** – today’s sales amount, **gold grams sold and value**, **silver grams sold and value**, old gold bought; a **Sales summary** for Today / 7 days / This month / This year / any dates with grams and amount by purity, GST vs Non-GST, and a *Sales PDF* button; 7-day chart, queue, staff present, stock.
- **Day book in grams** – opening cash **and opening gold / silver grams**; gold & silver movement for the day (bought, sold, other in / out) with **closing grams in hand**; manual entries in grams and/or money (goldsmith issue / receipt, repairs, expenses, bank deposits …). Entries can’t be edited or deleted, only cancelled with a reason. Printable PDF.
- **GST & reports** – GST by day (GST bills), sold by purity, CSV: sales register, old gold register, GST summary, **estimates CSV**; **Sales register PDF** and **Old gold purchase register PDF** for any dates.
- **Estimates CSV** – also on the *Estimates* screen (owner): every estimate in the chosen dates and status, with items, gold / silver grams, totals, who priced / approved, send-back reason and bill number.

## Backup & data (owner)

- **Download all data** at any time as **Excel (.xlsx)** – one sheet per table, every column – or as a printable **PDF**. Aadhaar numbers are masked; photos, signatures and selfies stay in the database backup. Every download is written to the audit log.
- **Sales & old gold purchase registers as PDF** for any dates.
- **Delete all data** – choose *Sales, estimates, old gold and day book* or *Everything (also attendance, customers and rates)*. One admin asks with a reason and password; **every active admin must approve with their own password** (24-hour window, one open request at a time). Any admin can reject. With a single admin, that admin's request is enough. After all approvals, an admin types `DELETE ALL DATA`, confirms the backup and the password. Users, settings, sign-in history, the audit log and **all stock** (pieces, tag numbers, stock entries, suppliers, categories, types, tag print records) are always kept; pieces that were on a deleted estimate go back to stock. Bill numbering continues unless *Restart numbering* was chosen (only for clearing test data before go-live); stock-entry numbers always continue.

## Attendance

| | |
|---|---|
| Who | Every salesperson / staff member has their own login (*Staff logins → Add salespeople*, or *Add user* → *Salesperson / staff*). Pricing and cashier logins can also mark attendance. Reports show each person's designation. |
| Check in / out | The employee reaches the shop, opens the app and presses **Check in**. The **server's time** (not the phone's) and the live GPS location are saved with it; the same for **Check out**. The server refuses the reading if it is older than 2 minutes, less accurate than the owner’s limit, or outside the shop circle. One check-in and one check-out per day. |
| Timings (owner) | **Attendance → Settings → Shop timings**: opening and closing time, grace minutes, how early check-in opens, half-day hours and the **weekly holiday**. Any employee can have **their own shift** (*Staff logins → Edit → Shift start / end*; blank = shop timings). Check-in is accepted from *opens early* minutes before the start until the closing time. A check-in after start + grace is marked **Late** (minutes counted from the start); a check-out before the closing time is marked **Left early**. The timing in force is saved with each day, so changing it later never rewrites history. |
| Shop location | **Attendance → Settings**: press *Use my current location* (best on a phone inside the shop – laptops often read only ±100–300 m, which is accepted with a warning), or **paste a Google Maps link** of the shop, or type latitude / longitude. Set the allowed radius (default 100 m), the staff GPS limit and a place name. *Only inside the shop* can be switched off (location is then still recorded). |
| Selfie | Owner switch **Selfie required**. When on, a live camera selfie is taken at check-in (no gallery upload) and stored with the record. |
| Owner view | Daily list (present / late / in shop / not in yet / absent / weekly off, times, late and early minutes, distance from shop, GPS accuracy, map link, selfie), **refused attempts with the reason and location**, monthly summary (present / working days, absent, late days and minutes, left early, half days, hours), CSV export with timing, late and early columns. *Enter check-out* for someone who forgot, with a reason (marked *entered by owner*). |
| Records | Check-in details can never be changed; check-out is written once; nothing can be deleted (database triggers). |

**Shop time everywhere.** Days and times use `DB_TIMEZONE` (default `Asia/Kolkata`). The app sets it on every database connection and also saves it on the database at start-up, so hosted databases that run on UTC (Neon, Supabase, Render …) still give Indian times.

**Phones need HTTPS.** Browsers share GPS and the camera only on `https://` (or on the server PC itself). Plain `http://192.168.x.x:3000` will show *Location works only on a secure (https://) address*. See **[docs/HTTPS.md](docs/HTTPS.md)** – the same HTTPS setup encrypts every counter too.

*Limits:* a phone with a "fake GPS" app can report a false location – the selfie, the accuracy limit and the refused-attempt log make this harder and visible, but no web app can fully prevent it.

---

## Install – option A: Docker (recommended)

On the shop server (Windows with Docker Desktop, or Linux):

```bash
cp .env.example .env          # then set DB_PASSWORD, SEAL_KEY, BACKUP_PASSWORD and SHOP_HOST (the server's IP)
docker compose up -d --build
```

Docker starts the app behind **Caddy (HTTPS)**. Install Caddy's certificate once on each counter and phone, then open
`https://<SHOP_HOST>` everywhere – see **[docs/HTTPS.md](docs/HTTPS.md)**. The app and database ports are not open to the network.

## Install – option B: Windows without Docker

See **[docs/INSTALL-WINDOWS.md](docs/INSTALL-WINDOWS.md)** (PostgreSQL + Node.js, about 20 minutes).

## First sign-in (no built-in passwords)

1. Start the server. Because there are no logins yet, the server window shows a box like **FIRST-TIME SETUP CODE: 7KQ2M9XP**.
2. Open the app. A one-time **Set up billing** screen asks for that code, the shop name, and the owner’s name, username and password. Only someone who can see the server window can create the owner.
3. The owner then:
   - **Settings** – real address, phone, GSTIN, bill terms and sign-in security (lock time, auto sign-out, staff working hours, one device per login).
   - **Today’s rates** – set every morning. Estimates and purchases are blocked until rates exist, and a banner warns when they are not from today.
   - **Staff logins** – create a login for each cashier and pricing employee with a temporary password. Each person must choose their own password at first sign-in.
   - **Products & stock** – add tagged items with HUID (optional).

## Security

| Area | What the software does |
|---|---|
| Encryption on the way | **HTTPS (TLS) for every counter and phone** through Caddy. With `FORCE_HTTPS=true` the server refuses plain `http://` from other computers (API calls get an error, pages are redirected to `https://`); only the server PC itself may use `http://localhost`. HSTS tells browsers to always use https. The sign-in page warns in red if it is opened over plain http. |
| Encryption at rest | Database backups are **encrypted with AES-256-GCM** (`BACKUP_PASSWORD`, key stretched with scrypt; changed or cut-off files are refused). The server disk should use **BitLocker**/LUKS. Passwords are never stored – only scrypt hashes; session tokens are stored only as SHA-256 hashes. The database port is never exposed to the network. |
| Sign-in | Server-side sessions in an **HttpOnly, SameSite=Strict cookie** (page scripts cannot read it). Passwords hashed with scrypt. Same response time for wrong usernames and wrong passwords. |
| Brute force | 5 wrong passwords lock that login for 15 minutes. 20 failures from one computer block it for 15 minutes. The owner can unlock from **Login activity**. |
| Idle | Screen **locks** after 10 minutes without activity (configurable). The server refuses all work until the password is entered, so refreshing the page cannot skip the lock. Automatic **sign-out** after 30 idle minutes, and every sign-in ends after 12 hours. |
| Devices | One device per login (optional). A new sign-in signs out the old device. |
| Staff hours | Optional working hours. Pricing and cashier staff cannot sign in, and are signed out, outside them. The owner can always sign in. |
| Account changes | Disabling a user, resetting their password or changing their counter signs them out everywhere immediately. Changing your own password signs out your other devices. |
| Passwords | At least 8 characters with letters and numbers, must not contain the username. Temporary passwords must be changed at first sign-in. |
| Web attacks | Writes need a custom header (blocks cross-site requests). Strict Content-Security-Policy, no framing, no referrer, no caching of API data, X-Powered-By hidden. |
| Records | Bills, vouchers, the sign-in history and the audit log are **append-only** – PostgreSQL triggers refuse updates and deletes, even for the owner. Bills and vouchers carry a keyed seal. |
| Sign-in screen | Shows the time left on a locked login as a countdown; wrong passwords shake the form and say how many tries are left. A first sign-in from a new computer or browser is shown on the welcome screen and written to the audit log. |
| Old gold | Seller photo required, checked as a real JPEG/PNG (not just by its name) in the server and in PostgreSQL. Photo, ID photo, signature, the people involved and the amount are sealed into the voucher – changing the photo afterwards shows *seal broken*. Quotes can’t be edited once sent (only re-priced after being sent back) and can’t be deleted. Vouchers can only come from an approved quote. |
| Privacy | Aadhaar shown as last 4 digits only. Camera and location are allowed for this app only (`Permissions-Policy: camera=(self), geolocation=(self)`); microphone and payments stay blocked. |
| Staff login | Attendance-only logins are refused by every route except sign-in and attendance (checked in the server guard, not just hidden in the menu). |
| Delete all data | Every active admin must approve with their password; the delete runs in one transaction and is written to the audit log. Stock is never part of it. |
| Visibility | **Login activity** (owner): who is signed in now, each person’s first sign-in, last sign-out and total time for any day, every session with how it ended, every failed attempt with computer and browser. Each person also sees their last sign-in and any failed attempts on their account when they sign in. |

**Login activity** shows whether this screen is encrypted and counts any sign-ins that came over plain http that day. Set-up steps: **[docs/HTTPS.md](docs/HTTPS.md)**.

*Why not "end-to-end" like WhatsApp?* The server has to read a bill to work out GST, number it, seal it and print it, so data is encrypted **on the way** (HTTPS) and **in storage** (BitLocker, encrypted backups), and only the logins you create can see it inside the app – role by role.

## Phones and tablets

Every screen works on phones: the sidebar becomes a menu drawer, tables turn into labelled cards, dialogs open as bottom sheets, and the estimate and old gold screens keep the total and main button in a fixed bar at the bottom. On a phone or tablet the pricing employee can take the seller’s photo directly with the device camera. Inputs use 16px text so phones don’t zoom in. The app respects the phone’s *reduce motion* setting.

## Backups

Backups are **encrypted (AES-256-GCM)** with `BACKUP_PASSWORD` before they touch the disk (`.dump.enc` files).

- Docker: `scripts/backup.sh` (schedule daily with cron). Restore command is at the top of the script.
- Windows: `scripts/backup-windows.bat` (schedule daily in Task Scheduler). Restore: `scripts\restore-windows.bat backups\<file>.dump.enc`.
- Any machine with Node.js can open a backup: `node scripts/backup-crypt.js decrypt <file>.dump.enc <file>.dump --env server/.env`.
- **Write down `BACKUP_PASSWORD`** – without it a backup cannot be restored. Keep it, and `SEAL_KEY`, away from the backups.
- Keep a copy outside the shop (pen drive or cloud folder). **Keep `SEAL_KEY` safe and never change it** – old bills are verified with it.
- To see the setup code again before setup is done, just restart the server.

## Project structure

```
database/migrations/   001_schema.sql   tables, numeric types, indexes
                       002_rules.sql    pricing, approval, billing, voucher functions, locks, seals, audit
                       003_security.sql sessions, sign-in history, lock and working-hour rules
                       004_rate_approval.sql special rates and owner approval
                       005_old_gold_approval.sql old gold quotes: photo, seller check, cashier approval, pay → sealed voucher
                       006_review_fixes.sql maker-checker uses the last person who priced; old gold rate-change check; seller-check indexes
                       007_client_requests.sql GST / Non-GST bills, day book grams, attendance (geofence, selfie), delete-all-data approvals
                       008_employees.sql   mobile and designation for each employee login
                       009_encryption.sql  records whether each sign-in came over https
                       010_attendance_timings.sql shop timings, own shifts, late / early minutes, weekly holiday
                       011_credit_sales.sql  credit requests (cashier asks, admin approves), pending amount on bills, sealed receipts
                       012_inventory.sql     inventory login, product types and tag numbers, stock inward, piece details and RFID, Non-GST extra discount
                       013_suppliers_tags_approvals.sql  supplier list, tag printer settings, owner approval switches for discounts
                       014_codes_categories_keep_stock.sql  supplier tag codes, categories & types, stock never deleted (withdraw), approval for lower tag charges
server/src/            NestJS API
  common/              auth guard, roles, tokens/passwords, validation, error messages
  modules/             auth (sessions, lockout, setup), security (login activity), masters (rates/settings/users/customers/audit), inventory (stock inward, products, RFID, scan & price, tag PDFs, stock CSV), estimates, oldgold (quotes, seller check, approve, pay), documents (bills/vouchers), reports (dashboard, day book, CSV, PDF registers), attendance, data (Excel/PDF backup, delete-all-data), dues (credit requests, pending dues, receipts)
  common/code128.ts    Code 128 barcodes for the tags (no extra packages)
  tags/                jewellery tags drawn dot by dot (layout.ts), bitmap font (font.ts, from Liberation Sans Narrow Bold – SIL Open Font License),
                       ZPL / TSPL commands, sending to a Windows / network / CUPS printer (printer.ts)
scripts/make-tag-font.py  makes tags/font.ts
  common/xlsx.ts       Excel writer (no extra packages)
  pdf/pdf.service.ts   A4 tax invoice / Non-GST bill, purchase voucher, day book, registers, full backup PDFs and jewellery tags (95 × 12 mm, 50 × 25 mm, A4 sheet)
client/src/            React app
  pages/               Inventory (stock inward, tag printing, scan & price, withdraw), Stock (products & tags), Categories (categories & types), Suppliers, TagPrinter, Approvals (owner price approvals), AttendanceAdmin, MyAttendance (check in / out, staff app), DataTools (backup & delete), Setup, Login, ChangePassword, Security (login activity), Dashboard, EstimateForm, EstimateList, Queue, Bills, Vouchers, OldGold, DayBook, Stock, Rates, Users, Settings, Reports, Audit, Dues (pending dues, credit approvals, receive payment)
  ui/  lib/            shared components (Scan: scan box and camera), barcode.ts (Code 128 reader for camera pictures), formatting, live price preview
scripts/               backups, Windows start script
Dockerfile, docker-compose.yml
```

## Development

```bash
# terminal 1 – API (needs PostgreSQL and server/.env)
cd server && npm install && npm run dev
# terminal 2 – screens with hot reload (proxies /api to :3000)
cd client && npm install && npm run dev      # http://localhost:5173
```

API base path is `/api`. Business rules live in `database/migrations/002_rules.sql`. To change a rule, add a new migration file (`003_…sql`) – never edit an applied one.

## Known limits (good next steps)

- PDFs use the standard PDF fonts, so names typed in Tamil script print as "?". Type names in English, or add an embedded Unicode font (Noto Sans Tamil) to `pdf.service.ts`.
- No sales returns / credit notes, old-gold exchange against a new bill on the same invoice, girvi/loans, schemes, or e-invoice (IRN). The database design leaves room for each.
- Direct printing to the TVS LP 46 Neo was tested against a stand-in network printer that received and checked the ZPL / TSPL; the first print on the real printer should be the *Print test tag*. Windows USB printing uses the Windows print spooler in RAW mode.
- RFID: readers are used in keyboard mode (they type the tag ID). A reader that only works through its own program needs that program's "keyboard output / wedge" option. Bulk stock-taking by waving a reader over a tray is not built in yet.
- Phone-camera scanning needs the `https://` address (browsers allow the camera only there). Very small, blurred barcodes need the phone closer or 2× zoom.
- Single shop. Multi-branch would add a `branch_id` to documents and numbering.

## Branding (KAJ logo)

- **Ledger theme** (v1.8, client request – "like the PDFs, not like AI"): the screens follow the printed bill – white paper on a light warm-grey desk, deep antique gold `#8B6B1F` for the crest, buttons and the double rule under each page title, printed-form section headings in small gold capitals, ruled tables with small-capital column heads, square corners, no soft shadows. Text uses the computer's own font (Segoe UI on Windows, Roboto on Android) like desktop counter software; only the shop name is in a serif, as on the letterhead. The admin menu is grouped (Counter · Old gold · Accounts · Staff · System) and today's rates sit in one ruled "rate board". One stylesheet: `client/src/styles.css`.
- **Motion**: pages fade in, dialogs and messages slide in, dashboard figures count up once. The KAJ crest has a soft gold glow that slowly breathes, and a light passes over it on the sign-in page. Everything switches off when the device asks for reduced motion.
- Screen logo: `client/public/brand/kaj-emblem-deepgold.png` – the same deep-gold crest printed on the bills. Other colour versions are kept in the same folder.
- **Bills print like a traditional jewellery tax invoice**: white paper, deep-gold crest letterhead with a double gold rule, ruled item table with **HSN (7113)**, gross / stone / net weight, rate per gram, VA, making, stone and amount with a totals row, a **GST summary by HSN** (taxable, CGST, SGST), amount in words, payments, terms and signatures. The crest comes from `server/src/pdf/brand-assets.ts` (two base64 PNGs).
- Shop address, phone numbers and GSTIN printed on the bill come from **Settings** (owner login). Fill them in once, e.g. *Karungal* and *86677 56418, 94896 01192*.
