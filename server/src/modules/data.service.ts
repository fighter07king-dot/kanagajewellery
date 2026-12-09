import { BadRequestException, Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { AuthUser, verifyPassword } from '../common/security';
import { dateOnly, dateTime, inr, weight } from '../common/format';
import { buildXlsx, Cell, SheetData } from '../common/xlsx';
import { PdfService, Shop } from '../pdf/pdf.service';

/** Every table, as the owner would read it. Aadhaar numbers are masked; photos and signatures stay in the database backup. */
const SHEETS: { name: string; sql: string }[] = [
  { name: 'Sales bills', sql: `
    SELECT b.bill_no AS "Bill no", CASE b.bill_type WHEN 'non_gst' THEN 'Non-GST' ELSE 'GST' END AS "Bill type", b.bill_date AS "Date", b.created_at AS "Time",
           e.est_no AS "Estimate", b.cust_name AS "Customer", b.cust_phone AS "Mobile", b.cust_address AS "Address", b.cust_pan AS "PAN",
           (SELECT coalesce(sum(i.net_wt) FILTER (WHERE p.metal='Gold'),0) FROM bill_items i JOIN purities p ON p.code=i.purity WHERE i.bill_id=b.id) AS "Gold net g",
           (SELECT coalesce(sum(i.net_wt) FILTER (WHERE p.metal='Silver'),0) FROM bill_items i JOIN purities p ON p.code=i.purity WHERE i.bill_id=b.id) AS "Silver net g",
           b.net_wt AS "Net wt g", b.sub_total AS "Gross amount", b.discount AS "Discount", b.taxable AS "Taxable", b.gst_pct AS "GST %", b.cgst AS "CGST", b.sgst AS "SGST",
           b.round_off AS "Round off", b.grand_total AS "Grand total",
           (SELECT string_agg(p.mode || ' ' || p.amount || coalesce(' ' || nullif(p.reference, ''), ''), ' | ' ORDER BY p.id) FROM bill_payments p WHERE p.bill_id = b.id) AS "Payments",
           b.credit_amount AS "Pending at billing", b.due_date AS "Due date", CASE WHEN b.credit_amount > 0 THEN bill_balance(b.id) ELSE 0 END AS "Balance now",
           pu.full_name AS "Priced by", au.full_name AS "Approved by", cu.full_name AS "Cashier", b.seal AS "Seal"
      FROM bills b JOIN estimates e ON e.id = b.estimate_id JOIN users pu ON pu.id = b.priced_by JOIN users au ON au.id = b.approved_by JOIN users cu ON cu.id = b.cashier_id
     ORDER BY b.id` },
  { name: 'Bill items', sql: `
    SELECT b.bill_no AS "Bill no", b.bill_date AS "Date", i.line_no AS "Line", i.tag AS "Tag", i.description AS "Description", i.purity AS "Purity", i.huid AS "HUID",
           i.gross_wt AS "Gross g", i.stone_wt AS "Stone g", i.net_wt AS "Net g", i.board_rate AS "Board rate", i.rate AS "Rate", i.metal_value AS "Metal value",
           i.va_pct AS "VA %", i.va_amount AS "VA", i.making AS "Making", i.stone_amount AS "Stone amount", i.amount AS "Amount"
      FROM bill_items i JOIN bills b ON b.id = i.bill_id ORDER BY b.id, i.line_no` },
  { name: 'Bill payments', sql: `
    SELECT b.bill_no AS "Bill no", b.bill_date AS "Date", p.mode AS "Mode", p.amount AS "Amount", p.reference AS "Reference"
      FROM bill_payments p JOIN bills b ON b.id = p.bill_id ORDER BY b.id, p.id` },
  { name: 'Dues received', sql: `
    SELECT r.receipt_no AS "Receipt no", r.receipt_date AS "Date", r.created_at AS "Time", b.bill_no AS "Bill no", r.cust_name AS "Customer", r.cust_phone AS "Mobile",
           r.balance_before AS "Pending before", r.amount AS "Received", r.balance_after AS "Pending after",
           (SELECT string_agg(p.mode || ' ' || p.amount || coalesce(' ' || nullif(p.reference, ''), ''), ' | ' ORDER BY p.id) FROM due_receipt_payments p WHERE p.receipt_id = r.id) AS "Payments",
           r.note AS "Note", u.full_name AS "Received by", r.seal AS "Seal"
      FROM due_receipts r JOIN bills b ON b.id = r.bill_id JOIN users u ON u.id = r.received_by ORDER BY r.id` },
  { name: 'Credit approvals', sql: `
    SELECT e.est_no AS "Estimate no", r.requested_at AS "Asked at", r.status AS "Status", e.cust_name AS "Customer", e.cust_phone AS "Mobile",
           CASE r.bill_type WHEN 'non_gst' THEN 'Non-GST' ELSE 'GST' END AS "Bill type", r.bill_total AS "Bill total", r.paid_now AS "Paid now", r.pending AS "Pending",
           r.due_date AS "Due date", r.note AS "Reason", ru.full_name AS "Asked by", du.full_name AS "Decided by", r.decided_at AS "Decided at",
           r.decision_note AS "Decision note", b.bill_no AS "Bill no", r.close_note AS "Closed"
      FROM credit_requests r JOIN estimates e ON e.id = r.estimate_id JOIN users ru ON ru.id = r.requested_by
      LEFT JOIN users du ON du.id = r.decided_by LEFT JOIN bills b ON b.id = r.bill_id ORDER BY r.id` },
  { name: 'Estimates', sql: `
    SELECT e.est_no AS "Estimate no", e.created_at AS "Created", e.status AS "Status", e.revision AS "Revision", e.cust_name AS "Customer", e.cust_phone AS "Mobile",
           e.net_wt AS "Net wt g", e.sub_total AS "Gross amount", e.discount AS "Discount", e.taxable AS "Taxable", e.cgst + e.sgst AS "GST", e.grand_total AS "Grand total",
           e.nongst_discount AS "Non-GST extra discount", round(greatest(e.taxable - e.nongst_discount, 0), 0) AS "Non-GST total",
           e.rate_note AS "Rate note", c.full_name AS "Priced by", d.full_name AS "Decided by", e.decided_at AS "Decided at", e.reject_reason AS "Send-back reason", b.bill_no AS "Bill no"
      FROM estimates e JOIN users c ON c.id = coalesce(e.priced_by, e.created_by) LEFT JOIN users d ON d.id = e.decided_by LEFT JOIN bills b ON b.id = e.bill_id ORDER BY e.id` },
  { name: 'Estimate items', sql: `
    SELECT e.est_no AS "Estimate no", i.line_no AS "Line", i.tag AS "Tag", i.description AS "Description", i.purity AS "Purity", i.gross_wt AS "Gross g", i.stone_wt AS "Stone g",
           i.net_wt AS "Net g", i.board_rate AS "Board rate", i.rate AS "Rate", i.va_pct AS "VA %", i.making AS "Making", i.stone_amount AS "Stone amount", i.amount AS "Amount"
      FROM estimate_items i JOIN estimates e ON e.id = i.estimate_id ORDER BY e.id, i.line_no` },
  { name: 'Old gold purchases', sql: `
    SELECT v.voucher_no AS "Voucher no", v.voucher_date AS "Date", v.created_at AS "Time", q.quote_no AS "Quote", v.seller_name AS "Seller", v.seller_phone AS "Mobile",
           v.seller_address AS "Address", v.id_type AS "ID type", mask_id(v.id_type, v.id_number) AS "ID number",
           (SELECT coalesce(sum(net_wt),0) FROM voucher_items i WHERE i.voucher_id = v.id) AS "Net g",
           (SELECT coalesce(sum(fine_wt),0) FROM voucher_items i WHERE i.voucher_id = v.id) AS "Fine g",
           v.gross_value AS "Gross value", v.less_charges AS "Less charges", v.payable AS "Paid", v.pay_mode AS "Mode", v.reference AS "Reference",
           pb.full_name AS "Priced by", ab.full_name AS "Approved by", c.full_name AS "Paid by", v.seal AS "Seal"
      FROM vouchers v JOIN users c ON c.id = v.cashier_id LEFT JOIN old_gold_quotes q ON q.id = v.quote_id
      LEFT JOIN users pb ON pb.id = v.priced_by LEFT JOIN users ab ON ab.id = v.approved_by ORDER BY v.id` },
  { name: 'Purchase items', sql: `
    SELECT v.voucher_no AS "Voucher no", v.voucher_date AS "Date", i.line_no AS "Line", i.description AS "Description", i.purity AS "Purity", i.metal AS "Metal",
           i.gross_wt AS "Gross g", i.less_wt AS "Less g", i.net_wt AS "Net g", i.touch_pct AS "Touch %", i.fine_wt AS "Fine g", i.rate AS "Rate", i.value AS "Value"
      FROM voucher_items i JOIN vouchers v ON v.id = i.voucher_id ORDER BY v.id, i.line_no` },
  { name: 'Old gold quotes', sql: `
    SELECT q.quote_no AS "Quote no", q.created_at AS "Created", q.status AS "Status", q.seller_name AS "Seller", q.seller_phone AS "Mobile", q.id_type AS "ID type",
           mask_id(q.id_type, q.id_number) AS "ID number", q.fine_wt AS "Fine g", q.gold_rate AS "Gold rate", q.board_gold AS "Board gold rate", q.payable AS "Payable",
           q.price_note AS "Price note", c.full_name AS "Priced by", d.full_name AS "Decided by", q.reject_reason AS "Send-back reason", q.cancel_reason AS "Cancel reason"
      FROM old_gold_quotes q JOIN users c ON c.id = coalesce(q.priced_by, q.created_by) LEFT JOIN users d ON d.id = q.decided_by ORDER BY q.id` },
  { name: 'Customers', sql: `
    SELECT c.name AS "Name", c.phone AS "Mobile", c.address AS "Address", c.pan AS "PAN", c.created_at AS "First seen",
           (SELECT count(*)::int FROM bills b WHERE b.customer_id = c.id) AS "Bills", (SELECT coalesce(sum(grand_total),0) FROM bills b WHERE b.customer_id = c.id) AS "Total bought"
      FROM customers c ORDER BY c.name` },
  { name: 'Products & stock', sql: `
    SELECT p.tag AS "Tag", p.rfid AS "RFID", pc.name AS "Category", pt.name AS "Type", p.name AS "Item", p.purity AS "Purity", p.gross_wt AS "Gross g", p.stone_wt AS "Stone g", p.gross_wt - p.stone_wt AS "Net g",
           p.stone_type AS "Stone", p.stone_pcs AS "Stone pcs", p.stone_amount AS "Stone value", p.va_pct AS "VA %", p.making AS "Making",
           CASE p.making_mode WHEN 'per_g' THEN 'per gram' ELSE 'per piece' END AS "Making per", p.size AS "Size", p.huid AS "HUID", p.status AS "Status",
           i.inward_no AS "Inward no", coalesce(sp.name, i.supplier) AS "Supplier", sp.code AS "Supplier code", u.full_name AS "Added by", p.created_at AS "Added on", p.updated_at AS "Updated", p.note AS "Note",
           (SELECT count(*)::int FROM doc_prints d WHERE d.kind = 'tag' AND d.doc_ref = p.tag) AS "Tag prints",
           p.withdrawn_at AS "Withdrawn on", wu.full_name AS "Withdrawn by", p.withdrawn_reason AS "Withdrawn because"
      FROM products p LEFT JOIN product_categories pc ON pc.code = p.category LEFT JOIN product_types pt ON pt.id = p.type_id
      LEFT JOIN users wu ON wu.id = p.withdrawn_by LEFT JOIN stock_inwards i ON i.id = p.inward_id
      LEFT JOIN suppliers sp ON sp.id = p.supplier_id LEFT JOIN users u ON u.id = p.created_by
     ORDER BY p.tag` },
  { name: 'Suppliers', sql: `
    SELECT s.name AS "Supplier", s.code AS "Tag code", s.phone AS "Phone", s.gstin AS "GSTIN", s.city AS "City", s.note AS "Note",
           CASE WHEN s.active THEN 'Yes' ELSE 'No' END AS "Active",
           (SELECT count(*)::int FROM products p WHERE p.supplier_id = s.id AND p.status = 'stock') AS "Pieces in stock",
           (SELECT count(*)::int FROM products p WHERE p.supplier_id = s.id AND p.status = 'sold') AS "Pieces sold",
           s.created_at AS "Added on"
      FROM suppliers s ORDER BY lower(s.name)` },
  { name: 'Categories & types', sql: `
    SELECT c.name AS "Category", c.code AS "Tag code", CASE WHEN c.active THEN 'Yes' ELSE 'No' END AS "Category on", t.name AS "Type",
           CASE WHEN t.id IS NULL THEN '' WHEN t.active THEN 'Yes' ELSE 'No' END AS "Type on",
           (SELECT count(*)::int FROM products p WHERE p.category = c.code AND (t.id IS NULL OR p.type_id = t.id)) AS "Pieces"
      FROM product_categories c LEFT JOIN product_types t ON t.category = c.code ORDER BY c.sort, c.name, t.sort, t.name` },
  { name: 'Stock inward', sql: `
    SELECT i.inward_no AS "Inward no", i.inward_date AS "Date", i.supplier AS "Brought by", i.supplier_ref AS "Supplier bill", i.note AS "Note",
           (SELECT count(*)::int FROM products p WHERE p.inward_id = i.id) AS "Pieces", (SELECT coalesce(sum(p.gross_wt), 0) FROM products p WHERE p.inward_id = i.id) AS "Gross g",
           u.full_name AS "Entered by", i.created_at AS "Entered at"
      FROM stock_inwards i JOIN users u ON u.id = i.created_by ORDER BY i.id` },
  { name: 'Rates history', sql: `
    SELECT r.set_at AS "Set at", u.full_name AS "Set by", r.g24 AS "24K", r.g22 AS "22K", r.g18 AS "18K", r.s999 AS "Silver 999", r.s925 AS "Silver 925",
           r.old_g24 AS "Old gold buy (fine)", r.old_silver AS "Old silver buy (fine)"
      FROM metal_rates r LEFT JOIN users u ON u.id = r.set_by ORDER BY r.id DESC` },
  { name: 'Day book openings', sql: `
    SELECT o.day AS "Day", o.amount AS "Opening cash", o.gold_g AS "Opening gold g", o.silver_g AS "Opening silver g", u.full_name AS "Set by", o.set_at AS "Set at"
      FROM cash_openings o LEFT JOIN users u ON u.id = o.set_by ORDER BY o.day DESC` },
  { name: 'Day book entries', sql: `
    SELECT 'DB-' || d.id AS "No", d.day AS "Day", d.created_at AS "Time", initcap(d.direction) AS "In/Out", d.category AS "Type", d.description AS "Details",
           d.metal AS "Metal", d.purity AS "Purity", d.grams AS "Grams", d.amount AS "Amount", d.pay_mode AS "Mode", d.reference AS "Reference",
           c.full_name AS "Entered by", CASE WHEN d.cancelled_at IS NULL THEN '' ELSE 'Cancelled' END AS "Status", d.cancel_reason AS "Cancel reason", x.full_name AS "Cancelled by"
      FROM daybook_entries d JOIN users c ON c.id = d.created_by LEFT JOIN users x ON x.id = d.cancelled_by ORDER BY d.day DESC, d.id` },
  { name: 'Attendance', sql: `
    SELECT a.day AS "Day", u.full_name AS "Name", u.username AS "Username", u.role AS "Login", a.check_in_at AS "Check in", a.in_distance_m AS "In distance m",
           a.in_accuracy_m AS "In GPS ±m", a.in_lat AS "In lat", a.in_lng AS "In lng", a.in_selfie IS NOT NULL AS "Selfie",
           a.check_out_at AS "Check out", a.out_distance_m AS "Out distance m", a.out_accuracy_m AS "Out GPS ±m", a.out_lat AS "Out lat", a.out_lng AS "Out lng",
           round(extract(epoch FROM (a.check_out_at - a.check_in_at)) / 3600, 2) AS "Hours",
           CASE WHEN a.out_manual THEN 'Closed by ' || ob.full_name || ': ' || coalesce(a.out_note, '') ELSE '' END AS "Note"
      FROM attendance a JOIN users u ON u.id = a.user_id LEFT JOIN users ob ON ob.id = a.out_by ORDER BY a.day DESC, u.full_name` },
  { name: 'Attendance refused', sql: `
    SELECT t.at AS "Time", u.full_name AS "Name", CASE t.action WHEN 'in' THEN 'Check in' ELSE 'Check out' END AS "Action", t.reason AS "Reason",
           t.distance_m AS "Distance m", t.accuracy_m AS "GPS ±m", t.lat AS "Lat", t.lng AS "Lng", t.ip AS "Network address"
      FROM attendance_attempts t JOIN users u ON u.id = t.user_id ORDER BY t.id DESC` },
  { name: 'Staff logins', sql: `
    SELECT u.full_name AS "Name", u.username AS "Username", u.role AS "Login type", u.designation AS "Designation", u.mobile AS "Mobile", u.active AS "Active", u.created_at AS "Created", u.last_login_at AS "Last sign-in"
      FROM users u ORDER BY u.active DESC, u.role, u.full_name` },
  { name: 'Sign-in history', sql: `
    SELECT e.at AS "Time", e.username AS "Username", e.counter AS "Counter", e.success AS "Success", e.reason AS "Result", e.ip AS "Network address", e.user_agent AS "Browser"
      FROM login_events e ORDER BY e.id DESC LIMIT 20000` },
  { name: 'Audit log', sql: `
    SELECT a.at AS "Time", u.full_name AS "User", a.action AS "Action", a.entity AS "Record", a.entity_ref AS "Reference", a.detail::text AS "Details"
      FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC` },
  { name: 'Settings', sql: `
    SELECT shop_name AS "Shop name", address AS "Address", phone AS "Phone", gstin AS "GSTIN", gst_pct AS "GST %", terms AS "Bill terms",
           att_lat AS "Shop latitude", att_lng AS "Shop longitude", att_radius_m AS "Attendance radius m", att_max_accuracy_m AS "Max GPS error m",
           att_geofence AS "Attendance only at shop", att_selfie_required AS "Selfie required", updated_at AS "Updated"
      FROM settings` },
  { name: 'Data delete requests', sql: `
    SELECT r.id AS "Request", r.requested_at AS "Requested", u.full_name AS "Requested by", r.scope AS "Scope", r.reset_numbering AS "Reset numbering", r.reason AS "Reason",
           r.status AS "Status", c.full_name AS "Closed by", r.closed_at AS "Closed at", r.summary::text AS "Deleted rows"
      FROM data_wipe_requests r JOIN users u ON u.id = r.requested_by LEFT JOIN users c ON c.id = r.closed_by ORDER BY r.id DESC` },
];

const SCOPE_LABEL: Record<string, string> = {
  transactions: 'Sales, estimates, old gold purchases and day book',
  everything: 'Everything: sales, estimates, old gold, day book, attendance, customers and rates',
};

@Injectable()
export class DataService {
  constructor(private readonly db: DbService, private readonly pdf: PdfService) {}

  private async shop(): Promise<Shop> {
    return (await this.db.one<Shop>('SELECT shop_name AS "shopName", address, phone, gstin, terms FROM settings WHERE id = 1'))!;
  }

  private async sheet(name: string, sql: string): Promise<SheetData> {
    const r = await this.db.pool.query(sql);
    const columns = r.fields.map((f) => f.name);
    const rows = r.rows.map((row) => columns.map((c) => cell(row[c])));
    return { name, columns, rows };
  }

  private async checkPassword(user: AuthUser, password: string, action: string) {
    const u = await this.db.one<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [user.id]);
    if (!u || !verifyPassword(password, u.password_hash)) {
      await this.db.query(`SELECT log_audit($1, 'data.bad_password', 'data', $2)`, [user.id, action]);
      throw new BadRequestException('Your password is incorrect.');
    }
  }

  // ---------------------------------------------------------------- Backup export
  async exportXlsx(user: AuthUser) {
    const shop = await this.shop();
    const sheets: SheetData[] = [];
    for (const s of SHEETS) sheets.push(await this.sheet(s.name, s.sql));
    const summary: SheetData = {
      name: 'Summary', columns: ['Item', 'Value'],
      rows: [['Shop', shop.shopName], ['Address', shop.address], ['GSTIN', shop.gstin], ['Backup taken', dateTime(new Date())], ['Taken by', user.name],
        ['Note', 'Aadhaar numbers are masked. Photos, signatures and selfies are not in Excel – they are in the database backup (scripts/backup).'],
        ...sheets.map((s): Cell[] => [`${s.name} (rows)`, s.rows.length])],
    };
    await this.db.query(`SELECT log_audit($1, 'data.export', 'data', 'xlsx', $2::jsonb)`, [user.id, JSON.stringify(Object.fromEntries(sheets.map((s) => [s.name, s.rows.length])))]);
    const stamp = fileStamp();
    return { name: `kanaga-full-backup-${stamp}.xlsx`, data: buildXlsx([summary, ...sheets], `${shop.shopName} full data backup`) };
  }

  async exportPdf(user: AuthUser) {
    const shop = await this.shop();
    const q = (sql: string) => this.db.query(sql);
    const [bills, vouchers, estimates, customers, products, rates, entries, openings, attendance, users, audit, counts] = await Promise.all([
      q(`SELECT b.bill_no, b.bill_type, b.bill_date, b.cust_name, b.cust_phone, b.taxable, b.cgst + b.sgst AS gst, b.grand_total,
                (SELECT coalesce(sum(i.net_wt) FILTER (WHERE p.metal='Gold'),0) FROM bill_items i JOIN purities p ON p.code=i.purity WHERE i.bill_id=b.id) AS gold,
                (SELECT coalesce(sum(i.net_wt) FILTER (WHERE p.metal='Silver'),0) FROM bill_items i JOIN purities p ON p.code=i.purity WHERE i.bill_id=b.id) AS silver,
                (SELECT string_agg(p.mode, ' + ' ORDER BY p.id) FROM bill_payments p WHERE p.bill_id = b.id) AS pay
           FROM bills b ORDER BY b.id`),
      q(`SELECT v.voucher_no, v.voucher_date, v.seller_name, v.seller_phone, v.id_type, mask_id(v.id_type, v.id_number) AS idn, v.payable, v.pay_mode,
                (SELECT coalesce(sum(net_wt),0) FROM voucher_items i WHERE i.voucher_id = v.id) AS net, (SELECT coalesce(sum(fine_wt),0) FROM voucher_items i WHERE i.voucher_id = v.id) AS fine
           FROM vouchers v ORDER BY v.id`),
      q(`SELECT e.est_no, e.created_at, e.status, e.cust_name, e.net_wt, e.grand_total, c.full_name AS priced, b.bill_no
           FROM estimates e JOIN users c ON c.id = coalesce(e.priced_by, e.created_by) LEFT JOIN bills b ON b.id = e.bill_id ORDER BY e.id`),
      q(`SELECT c.name, c.phone, c.address, c.pan, (SELECT count(*)::int FROM bills b WHERE b.customer_id = c.id) AS bills,
                (SELECT coalesce(sum(grand_total),0) FROM bills b WHERE b.customer_id = c.id) AS total FROM customers c ORDER BY c.name`),
      q(`SELECT p.tag, p.name, p.purity, p.gross_wt, p.stone_wt, p.gross_wt - p.stone_wt AS net, p.huid, p.rfid, p.status, i.inward_no
           FROM products p LEFT JOIN stock_inwards i ON i.id = p.inward_id ORDER BY p.tag`),
      q(`SELECT r.set_at, r.g24, r.g22, r.g18, r.s999, r.old_g24, u.full_name AS by FROM metal_rates r LEFT JOIN users u ON u.id = r.set_by ORDER BY r.id DESC LIMIT 400`),
      q(`SELECT d.id, d.day, d.direction, d.category, d.description, d.metal, d.grams, d.amount, d.pay_mode, d.cancelled_at IS NOT NULL AS cancelled FROM daybook_entries d ORDER BY d.day, d.id`),
      q(`SELECT day, amount, gold_g, silver_g FROM cash_openings ORDER BY day`),
      q(`SELECT a.day, u.full_name AS name, a.check_in_at, a.check_out_at, a.in_distance_m, a.out_distance_m, a.out_manual,
                round(extract(epoch FROM (a.check_out_at - a.check_in_at)) / 3600, 2) AS hours
           FROM attendance a JOIN users u ON u.id = a.user_id ORDER BY a.day, u.full_name`),
      q(`SELECT full_name, username, role, active, last_login_at FROM users ORDER BY active DESC, role, full_name`),
      q(`SELECT a.at, u.full_name AS who, a.action, a.entity_ref FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 1500`),
      this.db.one(`SELECT (SELECT count(*)::int FROM audit_log) AS audit`),
    ]);
    const S = (v: unknown) => (v === null || v === undefined ? '' : String(v));
    const [duesOpen, receipts] = await Promise.all([
      q(`SELECT b.bill_no, b.bill_date, b.cust_name, b.cust_phone, b.grand_total, b.credit_amount, bill_balance(b.id) AS balance, b.due_date
           FROM bills b WHERE b.credit_amount > 0 ORDER BY b.due_date, b.id`),
      q(`SELECT r.receipt_no, r.receipt_date, b.bill_no, r.cust_name, r.amount, r.balance_after,
                (SELECT string_agg(p.mode, ' + ' ORDER BY p.id) FROM due_receipt_payments p WHERE p.receipt_id = r.id) AS pay
           FROM due_receipts r JOIN bills b ON b.id = r.bill_id ORDER BY r.id`),
    ]);
    const sections = [
      { title: 'Sales bills', cols: [{ h: 'Date', w: 52 }, { h: 'Bill no.', w: 82 }, { h: 'Customer', w: 108 }, { h: 'Gold g', w: 48, a: 'r' as const }, { h: 'Silver g', w: 48, a: 'r' as const }, { h: 'GST', w: 54, a: 'r' as const }, { h: 'Paid by', w: 65 }, { h: 'Total', w: 70, a: 'r' as const }],
        rows: bills.map((b) => [dateOnly(b.bill_date), `${b.bill_no}\n${b.bill_type === 'non_gst' ? 'Non-GST' : 'GST'}`, `${b.cust_name}\n${b.cust_phone}`, weight(b.gold), weight(b.silver), inr(b.gst), S(b.pay), inr(b.grand_total)]) },
      { title: 'Old gold purchases', cols: [{ h: 'Date', w: 52 }, { h: 'Voucher no.', w: 82 }, { h: 'Seller', w: 140 }, { h: 'Net g', w: 54, a: 'r' as const }, { h: 'Fine g', w: 54, a: 'r' as const }, { h: 'Mode', w: 65 }, { h: 'Paid', w: 80, a: 'r' as const }],
        rows: vouchers.map((v) => [dateOnly(v.voucher_date), v.voucher_no, `${v.seller_name}\n${v.seller_phone} · ${v.id_type} ${v.idn}`, weight(v.net), weight(v.fine), v.pay_mode, inr(v.payable)]) },
      { title: 'Credit bills and balances', cols: [{ h: 'Bill date', w: 55 }, { h: 'Bill no.', w: 82 }, { h: 'Customer', w: 120 }, { h: 'Bill total', w: 70, a: 'r' as const }, { h: 'Pending at billing', w: 70, a: 'r' as const }, { h: 'Balance now', w: 70, a: 'r' as const }, { h: 'Due', w: 60 }],
        rows: duesOpen.map((d) => [dateOnly(d.bill_date), d.bill_no, `${d.cust_name}\n${d.cust_phone}`, inr(d.grand_total), inr(d.credit_amount), inr(d.balance), dateOnly(d.due_date)]) },
      { title: 'Dues received', cols: [{ h: 'Date', w: 55 }, { h: 'Receipt no.', w: 82 }, { h: 'Bill no.', w: 82 }, { h: 'Customer', w: 110 }, { h: 'Mode', w: 60 }, { h: 'Received', w: 70, a: 'r' as const }, { h: 'Balance after', w: 68, a: 'r' as const }],
        rows: receipts.map((r) => [dateOnly(r.receipt_date), r.receipt_no, r.bill_no, r.cust_name, S(r.pay), inr(r.amount), inr(r.balance_after)]) },
      { title: 'Estimates', cols: [{ h: 'Date', w: 70 }, { h: 'Estimate', w: 82 }, { h: 'Customer', w: 110 }, { h: 'Status', w: 60 }, { h: 'Net g', w: 50, a: 'r' as const }, { h: 'Priced by', w: 75 }, { h: 'Total', w: 80, a: 'r' as const }],
        rows: estimates.map((e) => [dateTime(e.created_at).slice(0, 10), `${e.est_no}${e.bill_no ? `\n${e.bill_no}` : ''}`, e.cust_name, e.status, weight(e.net_wt), e.priced, inr(e.grand_total)]) },
      { title: 'Day book openings', cols: [{ h: 'Day', w: 120 }, { h: 'Opening cash', w: 140, a: 'r' as const }, { h: 'Gold g', w: 133, a: 'r' as const }, { h: 'Silver g', w: 134, a: 'r' as const }],
        rows: openings.map((o) => [dateOnly(o.day), inr(o.amount), weight(o.gold_g), weight(o.silver_g)]) },
      { title: 'Day book entries', cols: [{ h: 'Day', w: 52 }, { h: 'No. / type', w: 80 }, { h: 'Details', w: 160 }, { h: 'In/Out', w: 40 }, { h: 'Grams', w: 70, a: 'r' as const }, { h: 'Mode', w: 50 }, { h: 'Amount', w: 75, a: 'r' as const }],
        rows: entries.map((d) => [dateOnly(d.day), `DB-${d.id}\n${d.category}`, d.cancelled ? `${d.description}\nCANCELLED` : d.description, d.direction, d.grams ? `${weight(d.grams)} ${d.metal}` : '', S(d.pay_mode), d.amount ? inr(d.amount) : '']) },
      { title: 'Customers', cols: [{ h: 'Name', w: 120 }, { h: 'Mobile', w: 70 }, { h: 'Address', w: 160 }, { h: 'PAN', w: 67 }, { h: 'Bills', w: 35, a: 'r' as const }, { h: 'Total', w: 75, a: 'r' as const }],
        rows: customers.map((c) => [c.name, c.phone, S(c.address), S(c.pan), String(c.bills), inr(c.total)]) },
      { title: 'Products & stock', cols: [{ h: 'Tag', w: 70 }, { h: 'Item', w: 150 }, { h: 'Purity', w: 50 }, { h: 'Gross g', w: 60, a: 'r' as const }, { h: 'Net g', w: 60, a: 'r' as const }, { h: 'HUID / RFID', w: 70 }, { h: 'Status', w: 67 }],
        rows: products.map((p) => [p.tag, `${p.name}${p.inward_no ? `\n${p.inward_no}` : ''}`, p.purity, weight(p.gross_wt), weight(p.net), [S(p.huid), p.rfid ? 'RFID' : ''].filter(Boolean).join('\n'), p.status]) },
      { title: 'Rates history', cols: [{ h: 'Set at', w: 95 }, { h: '24K', w: 70, a: 'r' as const }, { h: '22K', w: 70, a: 'r' as const }, { h: '18K', w: 70, a: 'r' as const }, { h: 'Silver', w: 60, a: 'r' as const }, { h: 'Old gold', w: 72, a: 'r' as const }, { h: 'Set by', w: 90 }],
        rows: rates.map((r) => [dateTime(r.set_at), inr(r.g24), inr(r.g22), inr(r.g18), inr(r.s999), inr(r.old_g24), S(r.by)]) },
      { title: 'Attendance', cols: [{ h: 'Day', w: 60 }, { h: 'Name', w: 130 }, { h: 'Check in', w: 70 }, { h: 'Check out', w: 90 }, { h: 'Hours', w: 50, a: 'r' as const }, { h: 'Distance in / out', w: 127, a: 'r' as const }],
        rows: attendance.map((a) => [dateOnly(a.day), a.name, dateTime(a.check_in_at).slice(11), a.check_out_at ? `${dateTime(a.check_out_at).slice(11)}${a.out_manual ? '\nclosed by owner' : ''}` : '-', a.hours != null ? String(a.hours) : '-',
          `${a.in_distance_m != null ? `${Math.round(a.in_distance_m)} m` : '-'} / ${a.out_distance_m != null ? `${Math.round(a.out_distance_m)} m` : '-'}`]) },
      { title: 'Staff logins', cols: [{ h: 'Name', w: 160 }, { h: 'Username', w: 110 }, { h: 'Login type', w: 80 }, { h: 'Active', w: 57 }, { h: 'Last sign-in', w: 120 }],
        rows: users.map((u) => [u.full_name, u.username, u.role, u.active ? 'Yes' : 'No', u.last_login_at ? dateTime(u.last_login_at) : 'Never']) },
      { title: 'Audit log', note: counts!.audit > 1500 ? `latest 1,500 of ${counts!.audit} – the Excel backup has all` : undefined,
        cols: [{ h: 'Time', w: 95 }, { h: 'User', w: 110 }, { h: 'Action', w: 140 }, { h: 'Reference', w: 182 }],
        rows: audit.map((a) => [dateTime(a.at), S(a.who), a.action, S(a.entity_ref)]) },
    ];
    const total = (rows: any[], k: string) => rows.reduce((s, r) => s + Number(r[k] || 0), 0);
    const summary: [string, string][] = [
      ['Taken by', user.name], ['Sales bills', `${bills.length} · Rs. ${inr(total(bills, 'grand_total'))}`],
      ['Pending dues now', `${duesOpen.filter((d) => Number(d.balance) > 0).length} bills · Rs. ${inr(total(duesOpen, 'balance'))}`],
      ['Gold sold', `${weight(total(bills, 'gold'))} g`], ['Silver sold', `${weight(total(bills, 'silver'))} g`],
      ['Old gold purchases', `${vouchers.length} · Rs. ${inr(total(vouchers, 'payable'))}`], ['Old gold fine weight', `${weight(total(vouchers, 'fine'))} g`],
      ['Estimates', String(estimates.length)], ['Customers', String(customers.length)], ['Products', String(products.length)], ['Attendance days', String(attendance.length)],
    ];
    await this.db.query(`SELECT log_audit($1, 'data.export', 'data', 'pdf', NULL)`, [user.id]);
    const stamp = fileStamp();
    return { name: `kanaga-full-backup-${stamp}.pdf`, data: await this.pdf.backup(shop, summary, sections) };
  }

  // ---------------------------------------------------------------- Delete all data
  async wipeStatus() {
    await this.db.query(`UPDATE data_wipe_requests SET status = 'cancelled', closed_at = now(), close_note = 'Expired' WHERE status IN ('pending','approved') AND expires_at < now()`);
    const [open, admins, history, counts] = await Promise.all([
      this.db.one(`
        SELECT r.id, r.scope, r.reset_numbering AS "resetNumbering", r.reason, r.status, r.requested_at AS "requestedAt", r.expires_at AS "expiresAt",
               u.full_name AS "requestedBy", r.requested_by AS "requestedById"
          FROM data_wipe_requests r JOIN users u ON u.id = r.requested_by WHERE r.status IN ('pending','approved') ORDER BY r.id DESC LIMIT 1`),
      this.db.query(`SELECT id, full_name AS name FROM users WHERE role = 'admin' AND active ORDER BY full_name`),
      this.db.query(`
        SELECT r.id, r.scope, r.reason, r.status, r.requested_at AS "requestedAt", u.full_name AS "requestedBy", c.full_name AS "closedBy", r.closed_at AS "closedAt",
               r.close_note AS "closeNote", r.summary
          FROM data_wipe_requests r JOIN users u ON u.id = r.requested_by LEFT JOIN users c ON c.id = r.closed_by
         WHERE r.status NOT IN ('pending','approved') ORDER BY r.id DESC LIMIT 10`),
      this.db.one(`SELECT (SELECT count(*)::int FROM bills) AS bills, (SELECT count(*)::int FROM estimates) AS estimates, (SELECT count(*)::int FROM vouchers) AS vouchers,
                          (SELECT count(*)::int FROM old_gold_quotes) AS quotes, (SELECT count(*)::int FROM daybook_entries) AS "daybook",
                          (SELECT count(*)::int FROM customers) AS customers, (SELECT count(*)::int FROM attendance) AS attendance`),
    ]);
    let votes: any[] = [];
    if (open) votes = await this.db.query(`SELECT v.admin_id AS "adminId", u.full_name AS name, v.approve, v.note, v.at FROM data_wipe_votes v JOIN users u ON u.id = v.admin_id WHERE v.request_id = $1 ORDER BY v.at`, [open.id]);
    return { open: open ? { ...open, scopeLabel: SCOPE_LABEL[open.scope], votes } : null, admins, history: history.map((h) => ({ ...h, scopeLabel: SCOPE_LABEL[h.scope] })), counts, scopes: SCOPE_LABEL };
  }

  async wipeRequest(user: AuthUser, d: { scope: string; resetNumbering: boolean; reason: string; password: string }) {
    await this.checkPassword(user, d.password, 'wipe_request');
    await this.db.query('SELECT fn_wipe_request($1, $2, $3, $4)', [user.id, d.scope, d.resetNumbering, d.reason]);
    return this.wipeStatus();
  }

  async wipeVote(user: AuthUser, id: number, d: { approve: boolean; note?: string; password: string }) {
    await this.checkPassword(user, d.password, 'wipe_vote');
    await this.db.query('SELECT fn_wipe_vote($1, $2, $3, $4)', [user.id, id, d.approve, d.note ?? null]);
    return this.wipeStatus();
  }

  async wipeCancel(user: AuthUser, id: number) {
    await this.db.query('SELECT fn_wipe_cancel($1, $2)', [user.id, id]);
    return this.wipeStatus();
  }

  async wipeExecute(user: AuthUser, id: number, d: { password: string; confirm: string }) {
    if (d.confirm.trim().toUpperCase() !== 'DELETE ALL DATA') throw new BadRequestException('Type DELETE ALL DATA to confirm.');
    await this.checkPassword(user, d.password, 'wipe_execute');
    const r = await this.db.one<{ counts: Record<string, number> }>('SELECT fn_wipe_execute($1, $2) AS counts', [user.id, id]);
    return { deleted: r!.counts, status: await this.wipeStatus() };
  }
}

/** 20261125-1530 in the shop's time zone */
function fileStamp() {
  const [d, t] = dateTime(new Date()).split(' ');
  const [dd, mm, yy] = d.split('-');
  return `${yy}${mm}${dd}-${t.replace(':', '')}`;
}

function cell(v: unknown): Cell {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return dateTime(v); // shop time zone, not the server's
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') return v;
  return JSON.stringify(v);
}
