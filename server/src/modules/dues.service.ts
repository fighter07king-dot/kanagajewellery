import { Injectable, NotFoundException } from '@nestjs/common';
import { config } from '../config';
import { DbService } from '../db/db.service';
import { AuthUser } from '../common/security';
import { csvRow, dateOnly, dateTime } from '../common/format';
import { PdfService, Shop } from '../pdf/pdf.service';

export type DueFilter = 'open' | 'overdue' | 'cleared' | 'all';
export interface PaymentInput { mode: string; amount: number; reference?: string }

const REQUEST = `
  SELECT r.id, r.estimate_id AS "estimateId", e.est_no AS "estNo", r.bill_type AS "billType", r.bill_total AS "billTotal",
         r.paid_now AS "paidNow", r.pending, r.due_date AS "dueDate", (r.due_date - r.requested_at::date) AS "days", r.note, r.status,
         r.requested_at AS "requestedAt", ru.full_name AS "requestedBy", r.requested_by AS "requestedById",
         r.decided_at AS "decidedAt", du.full_name AS "decidedBy", r.decision_note AS "decisionNote",
         r.closed_at AS "closedAt", r.close_note AS "closeNote", b.bill_no AS "billNo", r.bill_id AS "billId",
         e.cust_name AS "customerName", e.cust_phone AS "customerPhone", e.status AS "estimateStatus",
         (SELECT row_to_json(x) FROM (SELECT open_balance AS "openBalance", overdue, open_bills AS "openBills" FROM customer_dues(r.customer_id)) x) AS "customerDues"
    FROM credit_requests r JOIN estimates e ON e.id = r.estimate_id JOIN users ru ON ru.id = r.requested_by
    LEFT JOIN users du ON du.id = r.decided_by LEFT JOIN bills b ON b.id = r.bill_id`;

const DUE = `
  SELECT b.id AS "billId", b.bill_no AS "billNo", b.bill_date AS "billDate", b.bill_type AS "billType", b.cust_name AS "customerName",
         b.cust_phone AS "customerPhone", b.grand_total AS "grandTotal", b.credit_amount AS "creditAmount",
         b.credit_amount - bal.balance AS "received", bal.balance, b.due_date AS "dueDate",
         CASE WHEN bal.balance > 0 AND b.due_date < current_date THEN current_date - b.due_date ELSE 0 END AS "daysOverdue",
         CASE WHEN bal.balance > 0 THEN b.due_date - current_date END AS "daysLeft",
         (SELECT count(*)::int FROM due_receipts r WHERE r.bill_id = b.id) AS receipts,
         (SELECT max(r.created_at) FROM due_receipts r WHERE r.bill_id = b.id) AS "lastPaidAt",
         c.full_name AS cashier, ra.full_name AS "approvedBy"
    FROM bills b CROSS JOIN LATERAL (SELECT bill_balance(b.id) AS balance) bal
    JOIN users c ON c.id = b.cashier_id
    LEFT JOIN credit_requests cr ON cr.id = b.credit_request_id LEFT JOIN users ra ON ra.id = cr.decided_by
   WHERE b.credit_amount > 0`;

/** Credit sales: pending amounts asked by the cashier, approved by an admin, and paid later with receipts. */
@Injectable()
export class DuesService {
  constructor(private readonly db: DbService, private readonly pdf: PdfService) {}

  private async shop(): Promise<Shop> {
    return (await this.db.one<Shop>('SELECT shop_name AS "shopName", address, phone, gstin, terms FROM settings WHERE id = 1'))!;
  }

  // ---------- Credit requests ----------
  async request(user: AuthUser, estimateId: number, d: { billType: 'gst' | 'non_gst'; paidNow: number; dueDate: string; note: string }) {
    const r = await this.db.one<{ id: number }>('SELECT fn_credit_request($1, $2, $3, $4, $5::date, $6) AS id', [user.id, estimateId, d.billType, d.paidNow, d.dueDate, d.note]);
    return this.getRequest(r!.id);
  }

  async getRequest(id: number) {
    const r = await this.db.one(`${REQUEST} WHERE r.id = $1`, [id]);
    if (!r) throw new NotFoundException('Credit request not found.');
    return r;
  }

  /** Admin: everything (default: waiting). Cashier: their own requests plus every open one, so the counter sees what is approved. */
  requests(user: AuthUser, status?: string) {
    const statuses = status ? status.split(',') : null;
    return this.db.query(
      `${REQUEST} WHERE ($1::text[] IS NULL OR r.status = ANY($1))
         AND ($2::boolean OR r.requested_by = $3 OR r.status IN ('pending','approved'))
       ORDER BY r.id DESC LIMIT 300`,
      [statuses, user.role === 'admin', user.id]);
  }

  async decide(user: AuthUser, id: number, approve: boolean, note?: string) {
    await this.db.query('SELECT fn_credit_decide($1, $2, $3, $4)', [user.id, id, approve, note ?? null]);
    return this.getRequest(id);
  }

  async cancel(user: AuthUser, id: number, note?: string) {
    await this.db.query('SELECT fn_credit_cancel($1, $2, $3)', [user.id, id, note ?? null]);
    return this.getRequest(id);
  }

  // ---------- Dues ----------
  list(filter: DueFilter = 'open', q?: string) {
    const cond = filter === 'open' ? 'AND bal.balance > 0' : filter === 'overdue' ? 'AND bal.balance > 0 AND b.due_date < current_date' : filter === 'cleared' ? 'AND bal.balance = 0' : '';
    return this.db.query(
      `${DUE} ${cond}
         AND ($1::text IS NULL OR b.bill_no ILIKE '%'||$1||'%' OR b.cust_name ILIKE '%'||$1||'%' OR b.cust_phone LIKE '%'||$1||'%')
       ORDER BY ${filter === 'cleared' ? 'b.id DESC' : 'b.due_date, b.id'} LIMIT 1000`, [q || null]);
  }

  summary() {
    return this.db.one(`
      WITH d AS (SELECT b.id, b.due_date, bill_balance(b.id) AS bal FROM bills b WHERE b.credit_amount > 0)
      SELECT coalesce(sum(bal), 0) AS outstanding, count(*) FILTER (WHERE bal > 0)::int AS "openBills",
             coalesce(sum(bal) FILTER (WHERE due_date < current_date), 0) AS overdue,
             count(*) FILTER (WHERE bal > 0 AND due_date < current_date)::int AS "overdueBills",
             coalesce(sum(bal) FILTER (WHERE due_date BETWEEN current_date AND current_date + 7), 0) AS "dueThisWeek",
             (SELECT count(*)::int FROM credit_requests WHERE status = 'pending') AS "waitingApproval",
             (SELECT coalesce(sum(amount), 0) FROM due_receipts WHERE receipt_date = current_date) AS "receivedToday"
        FROM d`);
  }

  async get(billId: number) {
    const due = await this.db.one(`${DUE} AND b.id = $1`, [billId]);
    if (!due) throw new NotFoundException('This bill has no pending amount.');
    const [receipts, request, atBilling] = await Promise.all([
      this.db.query(
        `SELECT r.id, r.receipt_no AS "receiptNo", r.receipt_date AS "date", r.created_at AS "at", r.amount, r.balance_before AS "balanceBefore",
                r.balance_after AS "balanceAfter", r.note, u.full_name AS "receivedBy",
                (SELECT string_agg(p.mode || CASE WHEN p.reference <> '' THEN ' (' || p.reference || ')' ELSE '' END, ' + ' ORDER BY p.id)
                   FROM due_receipt_payments p WHERE p.receipt_id = r.id) AS "paidBy"
           FROM due_receipts r JOIN users u ON u.id = r.received_by WHERE r.bill_id = $1 ORDER BY r.id`, [billId]),
      this.db.one(`${REQUEST} WHERE r.bill_id = $1`, [billId]),
      this.db.query('SELECT mode, amount, reference FROM bill_payments WHERE bill_id = $1 ORDER BY id', [billId]),
    ]);
    const cash = await this.db.one<{ c: number }>('SELECT bill_cash_total($1) AS c', [billId]);
    return { ...due, receipts, request, paidAtBilling: atBilling, cashTaken: cash!.c };
  }

  async receive(user: AuthUser, billId: number, payments: PaymentInput[], note?: string) {
    const r = await this.db.one<{ no: string }>('SELECT fn_receive_due($1, $2, $3::jsonb, $4, $5) AS no', [user.id, billId, JSON.stringify(payments), note ?? '', config.sealKey]);
    const rc = await this.db.one<{ id: number; balance: number }>('SELECT id, balance_after AS balance FROM due_receipts WHERE receipt_no = $1', [r!.no]);
    return { receiptNo: r!.no, receiptId: rc!.id, balance: rc!.balance, due: await this.get(billId) };
  }

  async receipt(id: number) {
    const r = await this.db.one(
      `SELECT r.id, r.receipt_no AS "receiptNo", r.receipt_date AS "date", r.created_at AS "at", r.amount, r.balance_before AS "balanceBefore",
              r.balance_after AS "balanceAfter", r.note, r.seal, u.full_name AS "receivedBy", r.cust_name AS "customerName", r.cust_phone AS "customerPhone",
              b.bill_no AS "billNo", b.bill_date AS "billDate", b.grand_total AS "grandTotal", b.credit_amount AS "creditAmount", b.due_date AS "dueDate",
              b.bill_type AS "billType", b.cust_address AS "customerAddress", receipt_seal_ok(r.id, $2) AS "sealOk",
              (SELECT count(*)::int FROM doc_prints d WHERE d.kind = 'receipt' AND d.doc_ref = r.receipt_no) AS "printCount"
         FROM due_receipts r JOIN bills b ON b.id = r.bill_id JOIN users u ON u.id = r.received_by WHERE r.id = $1`, [id, config.sealKey]);
    if (!r) throw new NotFoundException('Receipt not found.');
    const payments = await this.db.query('SELECT mode, amount, reference FROM due_receipt_payments WHERE receipt_id = $1 ORDER BY id', [id]);
    return { ...r, payments };
  }

  async receiptPdf(id: number, user: AuthUser) {
    const r = await this.receipt(id);
    const n = r.printCount;
    await this.db.query('INSERT INTO doc_prints(kind, doc_ref, printed_by) VALUES ($1,$2,$3)', ['receipt', r.receiptNo, user.id]);
    return { name: `${r.receiptNo.replace(/\//g, '-')}.pdf`, data: await this.pdf.receipt(await this.shop(), r, n === 0 ? 'Original for customer' : `Duplicate copy ${n}`) };
  }

  /** Open dues for one customer (by mobile), shown before giving more credit. */
  async customer(phone: string) {
    return this.db.one(
      `SELECT c.name, c.phone, d.open_balance AS "openBalance", d.overdue, d.open_bills AS "openBills"
         FROM customers c CROSS JOIN LATERAL customer_dues(c.id) d WHERE c.phone = $1`, [phone]);
  }

  async csv(filter: DueFilter) {
    const rows = await this.list(filter);
    const out = [csvRow(['Bill no.', 'Bill date', 'Type', 'Customer', 'Mobile', 'Bill total', 'Pending at billing', 'Received later', 'Balance', 'Due date', 'Days overdue', 'Receipts', 'Last paid', 'Approved by']),
      ...rows.map((r) => csvRow([r.billNo, dateOnly(r.billDate), r.billType === 'gst' ? 'GST' : 'Non-GST', r.customerName, r.customerPhone, r.grandTotal, r.creditAmount,
        r.received, r.balance, dateOnly(r.dueDate), r.daysOverdue || '', r.receipts, r.lastPaidAt ? dateTime(r.lastPaidAt) : '', r.approvedBy || '']))];
    return { name: `pending-dues-${filter}.csv`, data: '﻿' + out.join('\r\n') };
  }
}
