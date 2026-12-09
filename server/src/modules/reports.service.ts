import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { AuthUser } from '../common/security';
import { csvRow, dateTime } from '../common/format';
import { PdfService, Shop } from '../pdf/pdf.service';

const MODES = ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque'];

/** Gold / silver net weight and item value of one bill, used in several queries. */
const BILL_METAL = `
  (SELECT coalesce(sum(i.net_wt) FILTER (WHERE p.metal = 'Gold'), 0) FROM bill_items i JOIN purities p ON p.code = i.purity WHERE i.bill_id = b.id) AS "goldWt",
  (SELECT coalesce(sum(i.net_wt) FILTER (WHERE p.metal = 'Silver'), 0) FROM bill_items i JOIN purities p ON p.code = i.purity WHERE i.bill_id = b.id) AS "silverWt"`;

export interface DaybookEntryInput {
  date?: string | null; direction: 'in' | 'out'; category: string; description: string;
  metal?: 'Gold' | 'Silver' | null; purity?: string | null; grams?: number | null;
  amount?: number | null; payMode?: string | null; reference?: string | null;
}

@Injectable()
export class ReportsService {
  constructor(private readonly db: DbService, private readonly pdf: PdfService) {}

  private shop() {
    return this.db.one<Shop>('SELECT shop_name AS "shopName", address, phone, gstin, terms FROM settings WHERE id = 1').then((s) => s!);
  }

  // ---------------------------------------------------------------- Dashboard
  async dashboard() {
    const [today, series, recent, stock, staff, month, queue, attendance] = await Promise.all([
      this.db.one(`
        WITH tb AS (SELECT * FROM bills WHERE bill_date = current_date),
             ti AS (SELECT i.*, p.metal FROM bill_items i JOIN tb ON tb.id = i.bill_id JOIN purities p ON p.code = i.purity)
        SELECT
          (SELECT coalesce(sum(grand_total),0) FROM tb) AS "sales",
          (SELECT count(*)::int FROM tb) AS "bills",
          (SELECT coalesce(sum(grand_total),0) FROM tb WHERE bill_type = 'gst') AS "gstSales",
          (SELECT coalesce(sum(grand_total),0) FROM tb WHERE bill_type = 'non_gst') AS "nonGstSales",
          (SELECT count(*)::int FROM tb WHERE bill_type = 'non_gst') AS "nonGstBills",
          (SELECT coalesce(sum(cgst + sgst),0) FROM tb) AS "gst",
          (SELECT coalesce(sum(net_wt),0) FROM ti WHERE metal='Gold') AS "goldWt",
          (SELECT coalesce(sum(net_wt),0) FROM ti WHERE metal='Silver') AS "silverWt",
          (SELECT coalesce(sum(amount),0) FROM ti WHERE metal='Gold') AS "goldAmt",
          (SELECT coalesce(sum(amount),0) FROM ti WHERE metal='Silver') AS "silverAmt",
          (SELECT count(*)::int FROM ti WHERE metal='Gold') AS "goldPcs",
          (SELECT count(*)::int FROM ti WHERE metal='Silver') AS "silverPcs",
          (SELECT coalesce(sum(payable),0) FROM vouchers WHERE voucher_date = current_date) AS "bought",
          (SELECT count(*)::int FROM vouchers WHERE voucher_date = current_date) AS "vouchers",
          (SELECT coalesce(sum(i.fine_wt),0) FROM voucher_items i JOIN vouchers v ON v.id=i.voucher_id WHERE v.voucher_date=current_date AND i.metal='Gold') AS "fineWt",
          (SELECT coalesce(sum(p.amount),0) FROM bill_payments p JOIN tb ON tb.id=p.bill_id WHERE p.mode='Cash')
            + (SELECT coalesce(sum(p.amount),0) FROM due_receipt_payments p JOIN due_receipts r ON r.id=p.receipt_id WHERE r.receipt_date=current_date AND p.mode='Cash') AS "cashIn",
          (SELECT coalesce(sum(credit_amount),0) FROM tb) AS "creditGiven",
          (SELECT coalesce(sum(amount),0) FROM due_receipts WHERE receipt_date = current_date) AS "duesReceived",
          (SELECT coalesce(sum(bill_balance(b.id)),0) FROM bills b WHERE b.credit_amount > 0) AS "duesOutstanding",
          (SELECT coalesce(sum(bill_balance(b.id)),0) FROM bills b WHERE b.credit_amount > 0 AND b.due_date < current_date) AS "duesOverdue",
          (SELECT count(*)::int FROM bills b WHERE b.credit_amount > 0 AND b.due_date < current_date AND bill_balance(b.id) > 0) AS "duesOverdueBills",
          (SELECT count(*)::int FROM credit_requests WHERE status = 'pending') AS "creditWaiting",
          (SELECT coalesce(sum(payable),0) FROM vouchers WHERE voucher_date=current_date AND pay_mode='Cash') AS "cashOut"`),
      this.db.query(`
        SELECT d::date AS "date",
               (SELECT coalesce(sum(grand_total),0) FROM bills WHERE bill_date = d::date) AS "sales",
               (SELECT coalesce(sum(payable),0) FROM vouchers WHERE voucher_date = d::date) AS "bought",
               (SELECT coalesce(sum(i.net_wt),0) FROM bill_items i JOIN bills b ON b.id = i.bill_id JOIN purities p ON p.code = i.purity WHERE b.bill_date = d::date AND p.metal = 'Gold') AS "goldWt",
               (SELECT coalesce(sum(i.net_wt),0) FROM bill_items i JOIN bills b ON b.id = i.bill_id JOIN purities p ON p.code = i.purity WHERE b.bill_date = d::date AND p.metal = 'Silver') AS "silverWt"
          FROM generate_series(current_date - 6, current_date, interval '1 day') d ORDER BY d`),
      this.db.query(`
        (SELECT 'sale' AS kind, id, bill_no AS no, cust_name AS name, grand_total AS amount, created_at AS at, bill_type AS "billType" FROM bills ORDER BY id DESC LIMIT 8)
        UNION ALL
        (SELECT 'oldgold', id, voucher_no, seller_name, payable, created_at, NULL FROM vouchers ORDER BY id DESC LIMIT 8)
        ORDER BY at DESC LIMIT 10`),
      this.db.query(`
        SELECT p.purity, pu.label, count(*)::int AS pieces, sum(p.gross_wt - p.stone_wt) AS "netWt"
          FROM products p JOIN purities pu ON pu.code = p.purity WHERE p.status = 'stock' GROUP BY p.purity, pu.label, pu.sort ORDER BY pu.sort`),
      this.db.query(`
        SELECT u.full_name AS name, count(*)::int AS bills, sum(b.grand_total) AS amount
          FROM bills b JOIN users u ON u.id = b.priced_by WHERE b.bill_date = current_date GROUP BY u.full_name ORDER BY amount DESC`),
      this.db.one(`
        SELECT coalesce(sum(grand_total),0) AS sales, coalesce(sum(cgst+sgst),0) AS gst, count(*)::int AS bills,
               coalesce((SELECT sum(i.net_wt) FROM bill_items i JOIN bills b ON b.id=i.bill_id JOIN purities p ON p.code=i.purity WHERE b.bill_date >= date_trunc('month', current_date)::date AND p.metal='Gold'),0) AS "goldWt",
               coalesce((SELECT sum(i.net_wt) FROM bill_items i JOIN bills b ON b.id=i.bill_id JOIN purities p ON p.code=i.purity WHERE b.bill_date >= date_trunc('month', current_date)::date AND p.metal='Silver'),0) AS "silverWt"
          FROM bills WHERE bill_date >= date_trunc('month', current_date)::date`),
      this.db.one(`SELECT count(*) FILTER (WHERE status='rate_review')::int AS "rateReview", count(*) FILTER (WHERE status='pending')::int AS pending, count(*) FILTER (WHERE status='approved')::int AS approved,
                (SELECT count(*)::int FROM old_gold_quotes WHERE status IN ('pending','approved')) AS "oldGold" FROM estimates`),
      this.db.one(`SELECT (SELECT count(*)::int FROM users u WHERE u.role <> 'admin' AND (u.active OR EXISTS (SELECT 1 FROM attendance a WHERE a.user_id = u.id AND a.day = current_date))) AS staff,
                          (SELECT count(*)::int FROM attendance WHERE day = current_date) AS present,
                          (SELECT count(*)::int FROM attendance WHERE day = current_date AND check_out_at IS NULL) AS "inShop"`),
    ]);
    return { today, series, recent, stock, staff, month, queue, attendance };
  }

  /** Sales amount and gold / silver grams sold for any period (dashboard period picker). */
  async salesSummary(from: string, to: string) {
    const [totals, purities, days] = await Promise.all([
      this.db.one(`
        WITH pb AS (SELECT * FROM bills WHERE bill_date BETWEEN $1 AND $2),
             pi AS (SELECT i.*, p.metal FROM bill_items i JOIN pb ON pb.id = i.bill_id JOIN purities p ON p.code = i.purity)
        SELECT (SELECT count(*)::int FROM pb) AS bills,
               (SELECT coalesce(sum(grand_total),0) FROM pb) AS total,
               (SELECT coalesce(sum(discount),0) FROM pb) AS discount,
               (SELECT coalesce(sum(cgst + sgst),0) FROM pb) AS gst,
               (SELECT count(*)::int FROM pb WHERE bill_type = 'gst') AS "gstBills",
               (SELECT coalesce(sum(grand_total),0) FROM pb WHERE bill_type = 'gst') AS "gstTotal",
               (SELECT count(*)::int FROM pb WHERE bill_type = 'non_gst') AS "nonGstBills",
               (SELECT coalesce(sum(grand_total),0) FROM pb WHERE bill_type = 'non_gst') AS "nonGstTotal",
               (SELECT coalesce(sum(net_wt),0) FROM pi WHERE metal = 'Gold') AS "goldWt",
               (SELECT coalesce(sum(net_wt),0) FROM pi WHERE metal = 'Silver') AS "silverWt",
               (SELECT coalesce(sum(amount),0) FROM pi WHERE metal = 'Gold') AS "goldAmt",
               (SELECT coalesce(sum(amount),0) FROM pi WHERE metal = 'Silver') AS "silverAmt",
               (SELECT count(*)::int FROM pi WHERE metal = 'Gold') AS "goldPcs",
               (SELECT count(*)::int FROM pi WHERE metal = 'Silver') AS "silverPcs",
               (SELECT coalesce(sum(v.payable),0) FROM vouchers v WHERE v.voucher_date BETWEEN $1 AND $2) AS bought,
               (SELECT coalesce(sum(i.fine_wt),0) FROM voucher_items i JOIN vouchers v ON v.id = i.voucher_id WHERE v.voucher_date BETWEEN $1 AND $2 AND i.metal = 'Gold') AS "boughtFine"`,
        [from, to]),
      this.db.query(`
        SELECT p.label, p.metal, count(*)::int AS pieces, sum(i.gross_wt) AS "grossWt", sum(i.net_wt) AS "netWt", sum(i.amount) AS amount
          FROM bill_items i JOIN bills b ON b.id = i.bill_id JOIN purities p ON p.code = i.purity
         WHERE b.bill_date BETWEEN $1 AND $2 GROUP BY p.label, p.metal, p.sort ORDER BY p.sort`, [from, to]),
      this.db.query(`
        SELECT b.bill_date AS "date", count(*)::int AS bills, sum(b.grand_total) AS total,
               sum((SELECT coalesce(sum(i.net_wt),0) FROM bill_items i JOIN purities p ON p.code = i.purity WHERE i.bill_id = b.id AND p.metal = 'Gold')) AS "goldWt",
               sum((SELECT coalesce(sum(i.net_wt),0) FROM bill_items i JOIN purities p ON p.code = i.purity WHERE i.bill_id = b.id AND p.metal = 'Silver')) AS "silverWt"
          FROM bills b WHERE b.bill_date BETWEEN $1 AND $2 GROUP BY b.bill_date ORDER BY b.bill_date`, [from, to]),
    ]);
    return { from, to, totals, purities, days };
  }

  // ---------------------------------------------------------------- Day book
  async daybook(date: string) {
    const [received, paid, opening, sales, oldgold, manual, sold, bought, duesPaid, dues] = await Promise.all([
      this.db.query(`SELECT p.mode, sum(p.amount) AS amount FROM bill_payments p JOIN bills b ON b.id = p.bill_id WHERE b.bill_date = $1 GROUP BY p.mode`, [date]),
      this.db.query(`SELECT pay_mode AS mode, sum(payable) AS amount FROM vouchers WHERE voucher_date = $1 GROUP BY pay_mode`, [date]),
      this.db.one<{ amount: number; goldG: number; silverG: number }>(`SELECT amount, gold_g AS "goldG", silver_g AS "silverG" FROM cash_openings WHERE day = $1`, [date]),
      this.db.query(`
        SELECT 'sale' AS kind, b.id, b.bill_no AS no, b.cust_name AS name, b.created_at AS at, 'in' AS dir, 'out' AS "metalDir",
               (SELECT coalesce(sum(p.amount), 0) FROM bill_payments p WHERE p.bill_id = b.id) AS amount,
               b.grand_total AS "billTotal", b.credit_amount AS credit, b.due_date AS "dueDate",
               b.bill_type AS "billType", ${BILL_METAL.replace(/"goldWt"/, '"goldG"').replace(/"silverWt"/, '"silverG"')}
          FROM bills b WHERE b.bill_date = $1`, [date]),
      this.db.query(`
        SELECT 'oldgold' AS kind, v.id, v.voucher_no AS no, v.seller_name AS name, v.payable AS amount, v.created_at AS at, 'out' AS dir, 'in' AS "metalDir",
               (SELECT coalesce(sum(net_wt) FILTER (WHERE metal = 'Gold'), 0) FROM voucher_items i WHERE i.voucher_id = v.id) AS "goldG",
               (SELECT coalesce(sum(net_wt) FILTER (WHERE metal = 'Silver'), 0) FROM voucher_items i WHERE i.voucher_id = v.id) AS "silverG"
          FROM vouchers v WHERE v.voucher_date = $1`, [date]),
      this.db.query(`
        SELECT 'manual' AS kind, d.id, 'DB-' || d.id AS no, d.description AS name, d.amount, d.created_at AS at, d.direction AS dir, d.direction AS "metalDir",
               d.category, d.metal, d.purity, d.grams, d.pay_mode AS mode, d.reference,
               CASE WHEN d.metal = 'Gold' THEN d.grams ELSE 0 END AS "goldG", CASE WHEN d.metal = 'Silver' THEN d.grams ELSE 0 END AS "silverG",
               d.cancelled_at IS NOT NULL AS cancelled, d.cancel_reason AS "cancelReason", c.full_name AS "createdBy", x.full_name AS "cancelledBy",
               d.created_by AS "createdById"
          FROM daybook_entries d JOIN users c ON c.id = d.created_by LEFT JOIN users x ON x.id = d.cancelled_by
         WHERE d.day = $1`, [date]),
      this.db.one(`
        SELECT coalesce(sum(i.net_wt) FILTER (WHERE p.metal = 'Gold'), 0) AS gold, coalesce(sum(i.net_wt) FILTER (WHERE p.metal = 'Silver'), 0) AS silver
          FROM bill_items i JOIN bills b ON b.id = i.bill_id JOIN purities p ON p.code = i.purity WHERE b.bill_date = $1`, [date]),
      this.db.one(`
        SELECT coalesce(sum(i.net_wt) FILTER (WHERE i.metal = 'Gold'), 0) AS gold, coalesce(sum(i.net_wt) FILTER (WHERE i.metal = 'Silver'), 0) AS silver,
               coalesce(sum(i.fine_wt) FILTER (WHERE i.metal = 'Gold'), 0) AS "fineGold"
          FROM voucher_items i JOIN vouchers v ON v.id = i.voucher_id WHERE v.voucher_date = $1`, [date]),
      this.db.query(`SELECT p.mode, sum(p.amount) AS amount FROM due_receipt_payments p JOIN due_receipts r ON r.id = p.receipt_id WHERE r.receipt_date = $1 GROUP BY p.mode`, [date]),
      this.db.query(`
        SELECT 'due' AS kind, r.id, r.receipt_no AS no, r.cust_name AS name, r.amount, r.created_at AS at, 'in' AS dir, 'in' AS "metalDir", 0 AS "goldG", 0 AS "silverG",
               b.bill_no AS "billNo", r.balance_after AS "balanceAfter",
               (SELECT string_agg(p.mode, ' + ' ORDER BY p.id) FROM due_receipt_payments p WHERE p.receipt_id = r.id) AS mode
          FROM due_receipts r JOIN bills b ON b.id = r.bill_id WHERE r.receipt_date = $1`, [date]),
    ]);
    const live = manual.filter((m) => !m.cancelled);
    const get = (rows: any[], m: string) => Number(rows.find((r) => r.mode === m)?.amount ?? 0);
    const manualBy = (dir: string, mode: string) => live.filter((m) => m.dir === dir && m.mode === mode).reduce((s, m) => s + Number(m.amount), 0);
    const metalBy = (dir: string, metal: string) => r3(live.filter((m) => m.dir === dir && m.metal === metal).reduce((s, m) => s + Number(m.grams), 0));
    const modes = MODES.map((m) => ({ mode: m, received: r2(get(received, m) + get(duesPaid, m) + manualBy('in', m)), paid: r2(get(paid, m) + manualBy('out', m)) }));
    const open = Number(opening?.amount ?? 0);
    const cashSales = get(received, 'Cash'), cashOldGold = get(paid, 'Cash'), cashDues = get(duesPaid, 'Cash');
    const cashOtherIn = manualBy('in', 'Cash'), cashOtherOut = manualBy('out', 'Cash');
    const metal = {
      opening: { gold: Number(opening?.goldG ?? 0), silver: Number(opening?.silverG ?? 0) },
      bought: { gold: Number(bought!.gold), silver: Number(bought!.silver), fineGold: Number(bought!.fineGold) },
      otherIn: { gold: metalBy('in', 'Gold'), silver: metalBy('in', 'Silver') },
      sold: { gold: Number(sold!.gold), silver: Number(sold!.silver) },
      otherOut: { gold: metalBy('out', 'Gold'), silver: metalBy('out', 'Silver') },
      closing: { gold: 0, silver: 0 },
    };
    metal.closing.gold = r3(metal.opening.gold + metal.bought.gold + metal.otherIn.gold - metal.sold.gold - metal.otherOut.gold);
    metal.closing.silver = r3(metal.opening.silver + metal.bought.silver + metal.otherIn.silver - metal.sold.silver - metal.otherOut.silver);
    const entries = [...sales, ...oldgold, ...dues, ...manual].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
    return {
      date, modes, opening: open, openingGoldG: metal.opening.gold, openingSilverG: metal.opening.silver,
      cashSales, cashDues, cashOldGold, cashOtherIn, cashOtherOut,
      cashIn: r2(cashSales + cashDues + cashOtherIn), cashOut: r2(cashOldGold + cashOtherOut),
      drawer: r2(open + cashSales + cashDues + cashOtherIn - cashOldGold - cashOtherOut),
      salesTotal: r2(sales.reduce((s, e) => s + Number(e.billTotal), 0)),
      receivedAtBilling: r2(sales.reduce((s, e) => s + Number(e.amount), 0)),
      creditGiven: r2(sales.reduce((s, e) => s + Number(e.credit), 0)),
      duesTotal: r2(dues.reduce((s, e) => s + Number(e.amount), 0)),
      duesCount: dues.length,
      boughtTotal: r2(oldgold.reduce((s, e) => s + Number(e.amount), 0)),
      otherInTotal: r2(live.filter((m) => m.dir === 'in').reduce((s, m) => s + Number(m.amount), 0)),
      otherOutTotal: r2(live.filter((m) => m.dir === 'out').reduce((s, m) => s + Number(m.amount), 0)),
      metal, entries,
    };
  }

  async setOpening(user: AuthUser, date: string, amount: number, goldG: number, silverG: number) {
    await this.db.query(
      `INSERT INTO cash_openings(day, amount, gold_g, silver_g, set_by) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (day) DO UPDATE SET amount = EXCLUDED.amount, gold_g = EXCLUDED.gold_g, silver_g = EXCLUDED.silver_g, set_by = EXCLUDED.set_by, set_at = now()`,
      [date, amount, goldG, silverG, user.id],
    );
    await this.db.query(`SELECT log_audit($1,'cash.opening','daybook',$2,$3::jsonb)`, [user.id, date, JSON.stringify({ amount, goldG, silverG })]);
    return this.daybook(date);
  }

  /** Manual day book line: metal in grams and/or money, in or out. Cashiers write today's book only. */
  async addEntry(user: AuthUser, d: DaybookEntryInput) {
    const today = (await this.db.one<{ d: string }>('SELECT current_date AS d'))!.d;
    const day = d.date || today;
    if (day > today) throw new BadRequestException('Day book entries cannot be made for a future date.');
    if (user.role !== 'admin' && day !== today) throw new ForbiddenException('Only the owner can add entries to an earlier day.');
    const grams = r3(Number(d.grams || 0)), amount = r2(Number(d.amount || 0));
    if (grams <= 0 && amount <= 0) throw new BadRequestException('Enter the grams, the amount, or both.');
    if (grams > 0 && !d.metal) throw new BadRequestException('Choose gold or silver for the grams.');
    if (amount > 0 && !d.payMode) throw new BadRequestException('Choose how the money was paid or received.');
    if (amount > 0 && d.payMode !== 'Cash' && !(d.reference || '').trim()) throw new BadRequestException(`Enter the reference number for ${d.payMode}.`);
    const r = await this.db.one<{ id: number }>(
      `INSERT INTO daybook_entries(day, direction, category, description, metal, purity, grams, amount, pay_mode, reference, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [day, d.direction, d.category.trim(), d.description.trim(), grams > 0 ? d.metal : null, grams > 0 ? (d.purity || '').trim() : '', grams,
        amount, amount > 0 ? d.payMode : null, amount > 0 ? (d.reference || '').trim() : '', user.id]);
    await this.db.query(`SELECT log_audit($1,'daybook.entry','daybook',$2,$3::jsonb)`, [user.id, `DB-${r!.id}`, JSON.stringify({ day, ...d, grams, amount })]);
    return this.daybook(day);
  }

  async cancelEntry(user: AuthUser, id: number, reason: string) {
    const e = await this.db.one<{ day: string; created_by: number; cancelled_at: string | null; today: boolean }>(
      'SELECT day, created_by, cancelled_at, day = current_date AS today FROM daybook_entries WHERE id = $1', [id]);
    if (!e) throw new NotFoundException('Entry not found.');
    if (e.cancelled_at) throw new BadRequestException('This entry is already cancelled.');
    if (user.role !== 'admin' && (e.created_by !== user.id || !e.today)) throw new ForbiddenException('You can cancel only your own entries made today. Ask the owner.');
    await this.db.query('UPDATE daybook_entries SET cancelled_by = $2, cancelled_at = now(), cancel_reason = $3 WHERE id = $1', [id, user.id, reason.trim()]);
    await this.db.query(`SELECT log_audit($1,'daybook.cancel','daybook',$2,$3::jsonb)`, [user.id, `DB-${id}`, JSON.stringify({ reason: reason.trim() })]);
    return this.daybook(e.day);
  }

  async daybookPdf(user: AuthUser, date: string) {
    const d = await this.daybook(date);
    await this.db.query(`INSERT INTO doc_prints(kind, doc_ref, printed_by) VALUES ('daybook', $1, $2)`, [date, user.id]);
    return { name: `daybook-${date}.pdf`, data: await this.pdf.daybook(await this.shop(), d) };
  }

  // ---------------------------------------------------------------- GST
  /** GST returns use GST bills only. Non-GST bills are shown separately. */
  async gst(from: string, to: string) {
    const [days, purities, totals, nonGst] = await Promise.all([
      this.db.query(`
        SELECT bill_date AS "date", count(*)::int AS bills, sum(taxable) AS taxable, sum(cgst) AS cgst, sum(sgst) AS sgst,
               sum(round_off) AS "roundOff", sum(grand_total) AS total
          FROM bills WHERE bill_type = 'gst' AND bill_date BETWEEN $1 AND $2 GROUP BY bill_date ORDER BY bill_date`, [from, to]),
      this.db.query(`
        SELECT p.label, p.metal, count(*)::int AS pieces, sum(i.net_wt) AS "netWt", sum(i.amount) AS amount
          FROM bill_items i JOIN bills b ON b.id = i.bill_id JOIN purities p ON p.code = i.purity
         WHERE b.bill_date BETWEEN $1 AND $2 GROUP BY p.label, p.metal, p.sort ORDER BY p.sort`, [from, to]),
      this.db.one(`
        SELECT count(*)::int AS bills, coalesce(sum(taxable),0) AS taxable, coalesce(sum(cgst),0) AS cgst, coalesce(sum(sgst),0) AS sgst,
               coalesce(sum(grand_total),0) AS total, coalesce(sum(discount),0) AS discount
          FROM bills WHERE bill_type = 'gst' AND bill_date BETWEEN $1 AND $2`, [from, to]),
      this.db.one(`SELECT count(*)::int AS bills, coalesce(sum(grand_total),0) AS total FROM bills WHERE bill_type = 'non_gst' AND bill_date BETWEEN $1 AND $2`, [from, to]),
    ]);
    const bought = await this.db.one(`
      SELECT count(*)::int AS vouchers, coalesce(sum(payable),0) AS paid,
             coalesce((SELECT sum(i.fine_wt) FROM voucher_items i JOIN vouchers v ON v.id=i.voucher_id WHERE v.voucher_date BETWEEN $1 AND $2 AND i.metal='Gold'),0) AS "fineGold"
        FROM vouchers WHERE voucher_date BETWEEN $1 AND $2`, [from, to]);
    return { from, to, days, purities, totals, nonGst, bought };
  }

  // ---------------------------------------------------------------- CSV
  async csv(kind: 'bills' | 'vouchers' | 'gst' | 'estimates', from: string, to: string, status?: string): Promise<{ name: string; data: string }> {
    let rows: string[] = [];
    if (kind === 'bills') {
      const r = await this.db.query(`
        SELECT b.bill_no, b.bill_type, b.bill_date, b.created_at, b.cust_name, b.cust_phone, b.cust_pan, ${BILL_METAL}, b.net_wt, b.sub_total, b.discount, b.taxable, b.cgst, b.sgst,
               b.round_off, b.grand_total, (SELECT string_agg(p.mode||' '||p.amount||coalesce(' '||nullif(p.reference,''),''), ' | ' ORDER BY p.id) FROM bill_payments p WHERE p.bill_id=b.id) AS pay,
               pu.full_name AS priced, au.full_name AS approved, cu.full_name AS cashier
          FROM bills b JOIN users pu ON pu.id=b.priced_by JOIN users au ON au.id=b.approved_by JOIN users cu ON cu.id=b.cashier_id
         WHERE b.bill_date BETWEEN $1 AND $2 ORDER BY b.id`, [from, to]);
      rows = [csvRow(['Bill no', 'Bill type', 'Date', 'Time', 'Customer', 'Mobile', 'PAN', 'Gold net wt (g)', 'Silver net wt (g)', 'Net wt (g)', 'Gross amount', 'Discount', 'Taxable', 'CGST', 'SGST', 'Round off', 'Grand total', 'Payments', 'Priced by', 'Approved by', 'Cashier']),
        ...r.map((x) => csvRow([x.bill_no, x.bill_type === 'non_gst' ? 'Non-GST' : 'GST', x.bill_date, dateTime(x.created_at).slice(11), x.cust_name, x.cust_phone, x.cust_pan, x.goldWt, x.silverWt, x.net_wt, x.sub_total, x.discount, x.taxable, x.cgst, x.sgst, x.round_off, x.grand_total, x.pay, x.priced, x.approved, x.cashier]))];
    } else if (kind === 'vouchers') {
      const r = await this.db.query(`
        SELECT v.voucher_no, v.voucher_date, v.seller_name, v.seller_phone, v.id_type, mask_id(v.id_type, v.id_number) AS id_number,
               (SELECT sum(net_wt) FROM voucher_items i WHERE i.voucher_id=v.id) AS net, (SELECT sum(fine_wt) FROM voucher_items i WHERE i.voucher_id=v.id) AS fine,
               v.gross_value, v.less_charges, v.payable, v.pay_mode, v.reference, u.full_name AS cashier
          FROM vouchers v JOIN users u ON u.id=v.cashier_id WHERE v.voucher_date BETWEEN $1 AND $2 ORDER BY v.id`, [from, to]);
      rows = [csvRow(['Voucher no', 'Date', 'Seller', 'Mobile', 'ID type', 'ID number', 'Net wt (g)', 'Fine wt (g)', 'Gross value', 'Less charges', 'Paid', 'Mode', 'Reference', 'Cashier']),
        ...r.map((x) => csvRow([x.voucher_no, x.voucher_date, x.seller_name, x.seller_phone, x.id_type, x.id_number, x.net, x.fine, x.gross_value, x.less_charges, x.payable, x.pay_mode, x.reference, x.cashier]))];
    } else if (kind === 'estimates') {
      const statuses = status ? status.split(',').filter((s) => ['rate_review', 'pending', 'approved', 'rejected', 'billed'].includes(s)) : null;
      const r = await this.db.query(`
        SELECT e.est_no, e.created_at, e.status, e.revision, e.cust_name, e.cust_phone, e.cust_pan,
               (SELECT count(*)::int FROM estimate_items i WHERE i.estimate_id = e.id) AS items,
               (SELECT coalesce(sum(i.net_wt) FILTER (WHERE p.metal='Gold'),0) FROM estimate_items i JOIN purities p ON p.code=i.purity WHERE i.estimate_id = e.id) AS gold,
               (SELECT coalesce(sum(i.net_wt) FILTER (WHERE p.metal='Silver'),0) FROM estimate_items i JOIN purities p ON p.code=i.purity WHERE i.estimate_id = e.id) AS silver,
               (SELECT string_agg(i.description || ' ' || i.purity || ' ' || i.net_wt || 'g', '; ' ORDER BY i.line_no) FROM estimate_items i WHERE i.estimate_id = e.id) AS lines,
               e.net_wt, e.sub_total, e.discount, e.taxable, e.cgst + e.sgst AS gst, e.grand_total,
               EXISTS (SELECT 1 FROM estimate_items i WHERE i.estimate_id = e.id AND i.rate <> i.board_rate) AS special, e.rate_note,
               c.full_name AS priced, d.full_name AS decided, e.decided_at, e.reject_reason, b.bill_no, b.bill_type
          FROM estimates e JOIN users c ON c.id = coalesce(e.priced_by, e.created_by) LEFT JOIN users d ON d.id = e.decided_by LEFT JOIN bills b ON b.id = e.bill_id
         WHERE e.created_at::date BETWEEN $1 AND $2 AND ($3::text[] IS NULL OR e.status = ANY($3))
         ORDER BY e.id`, [from, to, statuses && statuses.length ? statuses : null]);
      const ST: Record<string, string> = { rate_review: 'Owner rate approval', pending: 'Awaiting cashier', approved: 'Approved', rejected: 'Sent back', billed: 'Billed' };
      rows = [csvRow(['Estimate no', 'Date', 'Time', 'Status', 'Revision', 'Customer', 'Mobile', 'PAN', 'Items', 'Item details', 'Gold net wt (g)', 'Silver net wt (g)', 'Net wt (g)', 'Gross amount', 'Discount', 'Taxable', 'GST', 'Grand total (with GST)', 'Special rate', 'Rate note', 'Priced by', 'Approved / sent back by', 'Decided at', 'Send-back reason', 'Bill no', 'Bill type']),
        ...r.map((x) => csvRow([x.est_no, dateTime(x.created_at).slice(0, 10), dateTime(x.created_at).slice(11), ST[x.status] || x.status, x.revision, x.cust_name, x.cust_phone, x.cust_pan, x.items, x.lines, x.gold, x.silver, x.net_wt, x.sub_total, x.discount, x.taxable, x.gst, x.grand_total,
          x.special ? 'Yes' : 'No', x.rate_note, x.priced, x.decided, x.decided_at ? dateTime(x.decided_at) : '', x.reject_reason, x.bill_no, x.bill_no ? (x.bill_type === 'non_gst' ? 'Non-GST' : 'GST') : '']))];
    } else {
      const g = await this.gst(from, to);
      rows = [csvRow(['Date', 'GST bills', 'Taxable', 'CGST', 'SGST', 'Round off', 'Total']),
        ...g.days.map((d: any) => csvRow([d.date, d.bills, d.taxable, d.cgst, d.sgst, d.roundOff, d.total])),
        csvRow(['TOTAL', g.totals!.bills, g.totals!.taxable, g.totals!.cgst, g.totals!.sgst, '', g.totals!.total]),
        csvRow([]), csvRow(['Non-GST bills (not in GST return)', g.nonGst!.bills, '', '', '', '', g.nonGst!.total])];
    }
    return { name: `${kind}-${from}-to-${to}.csv`, data: '﻿' + rows.join('\r\n') };
  }

  // ---------------------------------------------------------------- PDF registers
  async registerPdf(user: AuthUser, kind: 'sales' | 'purchases', from: string, to: string) {
    let data: { rows: any[]; totals: any };
    if (kind === 'sales') {
      const rows = await this.db.query(`
        SELECT b.id, b.bill_no AS "billNo", b.bill_type AS "billType", b.bill_date AS "billDate", b.cust_name AS "customerName", b.cust_phone AS "customerPhone",
               b.taxable, b.cgst, b.sgst, b.grand_total AS "grandTotal", ${BILL_METAL},
               (SELECT string_agg(p.mode, ' + ' ORDER BY p.id) FROM bill_payments p WHERE p.bill_id = b.id) AS "paidBy"
          FROM bills b WHERE b.bill_date BETWEEN $1 AND $2 ORDER BY b.bill_date, b.id`, [from, to]);
      const sum = (k: string) => rows.reduce((s, r) => s + Number(r[k] || 0), 0);
      data = { rows, totals: {
        bills: rows.length, gstBills: rows.filter((r) => r.billType !== 'non_gst').length, nonGstBills: rows.filter((r) => r.billType === 'non_gst').length,
        total: r2(sum('grandTotal')), taxable: r2(sum('taxable')), gst: r2(sum('cgst') + sum('sgst')), goldWt: r3(sum('goldWt')), silverWt: r3(sum('silverWt')),
      } };
    } else {
      const rows = await this.db.query(`
        SELECT v.id, v.voucher_no AS "voucherNo", v.voucher_date AS "voucherDate", v.seller_name AS "sellerName", v.seller_phone AS "sellerPhone",
               v.id_type AS "idType", mask_id(v.id_type, v.id_number) AS "idNumber", v.payable, v.pay_mode AS "payMode",
               (SELECT string_agg(DISTINCT i.metal, ' + ') FROM voucher_items i WHERE i.voucher_id = v.id) AS metals,
               (SELECT coalesce(sum(net_wt),0) FROM voucher_items i WHERE i.voucher_id = v.id) AS "netWt",
               (SELECT coalesce(sum(fine_wt),0) FROM voucher_items i WHERE i.voucher_id = v.id) AS "fineWt",
               (SELECT coalesce(sum(net_wt) FILTER (WHERE metal='Gold'),0) FROM voucher_items i WHERE i.voucher_id = v.id) AS "goldNet",
               (SELECT coalesce(sum(fine_wt) FILTER (WHERE metal='Gold'),0) FROM voucher_items i WHERE i.voucher_id = v.id) AS "goldFine",
               (SELECT coalesce(sum(net_wt) FILTER (WHERE metal='Silver'),0) FROM voucher_items i WHERE i.voucher_id = v.id) AS "silverNet",
               (SELECT coalesce(sum(fine_wt) FILTER (WHERE metal='Silver'),0) FROM voucher_items i WHERE i.voucher_id = v.id) AS "silverFine"
          FROM vouchers v WHERE v.voucher_date BETWEEN $1 AND $2 ORDER BY v.voucher_date, v.id`, [from, to]);
      const sum = (k: string) => rows.reduce((s, r) => s + Number(r[k] || 0), 0);
      data = { rows, totals: { vouchers: rows.length, paid: r2(sum('payable')), goldNet: r3(sum('goldNet')), goldFine: r3(sum('goldFine')), silverNet: r3(sum('silverNet')), silverFine: r3(sum('silverFine')) } };
    }
    await this.db.query(`SELECT log_audit($1,'report.register_pdf','report',$2,$3::jsonb)`, [user.id, kind, JSON.stringify({ from, to, rows: data.rows.length })]);
    return { name: `${kind === 'sales' ? 'sales' : 'old-gold-purchases'}-register-${from}-to-${to}.pdf`, data: await this.pdf.register(await this.shop(), kind, from, to, data) };
  }
}

function r2(v: number) { return Math.round((v + Number.EPSILON) * 100) / 100; }
function r3(v: number) { return Math.round((v + Number.EPSILON) * 1000) / 1000; }
