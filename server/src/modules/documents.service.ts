import { Injectable, NotFoundException } from '@nestjs/common';
import { config } from '../config';
import { DbService } from '../db/db.service';
import { AuthUser } from '../common/security';
import { PdfService, Shop } from '../pdf/pdf.service';

/** Bills and old gold vouchers: read-only after creation, printable as PDF. */
@Injectable()
export class DocumentsService {
  constructor(private readonly db: DbService, private readonly pdf: PdfService) {}

  private async shop(): Promise<Shop> {
    return (await this.db.one<Shop>('SELECT shop_name AS "shopName", address, phone, gstin, terms FROM settings WHERE id = 1'))!;
  }

  private async nextCopy(kind: 'bill' | 'voucher', ref: string, user: AuthUser) {
    const r = await this.db.one<{ n: number }>('SELECT count(*)::int AS n FROM doc_prints WHERE kind = $1 AND doc_ref = $2', [kind, ref]);
    await this.db.query('INSERT INTO doc_prints(kind, doc_ref, printed_by) VALUES ($1,$2,$3)', [kind, ref, user.id]);
    return r!.n;
  }

  // ---------- Bills ----------
  listBills(q?: string, from?: string, to?: string, type?: string) {
    return this.db.query(
      `SELECT b.id, b.bill_no AS "billNo", b.bill_date AS "billDate", b.created_at AS "createdAt", b.cust_name AS "customerName",
              b.cust_phone AS "customerPhone", b.net_wt AS "netWt", b.taxable, b.cgst, b.sgst, b.grand_total AS "grandTotal", b.bill_type AS "billType",
              (SELECT string_agg(p.mode, ' + ' ORDER BY p.id) FROM bill_payments p WHERE p.bill_id = b.id) AS "paidBy",
              c.full_name AS "cashier", b.credit_amount AS "creditAmount", b.due_date AS "dueDate",
              CASE WHEN b.credit_amount > 0 THEN bill_balance(b.id) ELSE 0 END AS "balance"
         FROM bills b JOIN users c ON c.id = b.cashier_id
        WHERE ($1::text IS NULL OR b.bill_no ILIKE '%'||$1||'%' OR b.cust_name ILIKE '%'||$1||'%' OR b.cust_phone LIKE '%'||$1||'%')
          AND ($2::date IS NULL OR b.bill_date >= $2) AND ($3::date IS NULL OR b.bill_date <= $3)
          AND ($4::text IS NULL OR b.bill_type = $4)
        ORDER BY b.id DESC LIMIT 1000`,
      [q || null, from || null, to || null, type === 'gst' || type === 'non_gst' ? type : null],
    );
  }

  async getBill(id: number) {
    const b = await this.db.one(
      `SELECT b.id, b.bill_no AS "billNo", b.bill_date AS "billDate", b.created_at AS "createdAt", e.est_no AS "estNo",
              b.cust_name AS "customerName", b.cust_phone AS "customerPhone", b.cust_address AS "customerAddress", b.cust_pan AS "customerPan",
              b.gst_pct AS "gstPct", b.discount, b.sub_total AS "subTotal", b.taxable, b.cgst, b.sgst, b.round_off AS "roundOff",
              b.grand_total AS "grandTotal", b.net_wt AS "netWt", b.seal, b.bill_type AS "billType",
              pb.full_name AS "pricedBy", ab.full_name AS "approvedBy", cb.full_name AS "cashier",
              bill_seal_ok(b.id, $2) AS "sealOk",
              (SELECT count(*)::int FROM doc_prints d WHERE d.kind = 'bill' AND d.doc_ref = b.bill_no) AS "printCount",
              b.credit_amount AS "creditAmount", b.due_date AS "dueDate", CASE WHEN b.credit_amount > 0 THEN bill_balance(b.id) ELSE 0 END AS "balance",
              (SELECT du.full_name FROM credit_requests cr JOIN users du ON du.id = cr.decided_by WHERE cr.id = b.credit_request_id) AS "creditApprovedBy"
         FROM bills b JOIN estimates e ON e.id = b.estimate_id
         JOIN users pb ON pb.id = b.priced_by JOIN users ab ON ab.id = b.approved_by JOIN users cb ON cb.id = b.cashier_id
        WHERE b.id = $1`,
      [id, config.sealKey],
    );
    if (!b) throw new NotFoundException('Bill not found.');
    const [items, payments, receipts] = await Promise.all([
      this.db.query(
        `SELECT i.line_no AS "lineNo", i.tag, i.description, i.purity, p.label AS "purityLabel", i.huid, i.gross_wt AS "grossWt",
                i.stone_wt AS "stoneWt", i.net_wt AS "netWt", i.board_rate AS "boardRate", i.rate, i.metal_value AS "metalValue", i.va_pct AS "vaPct",
                i.va_amount AS "vaAmount", i.making, i.stone_amount AS "stoneAmount", i.amount
           FROM bill_items i JOIN purities p ON p.code = i.purity WHERE i.bill_id = $1 ORDER BY i.line_no`, [id]),
      this.db.query('SELECT mode, amount, reference FROM bill_payments WHERE bill_id = $1 ORDER BY id', [id]),
      this.db.query(`SELECT r.id, r.receipt_no AS "receiptNo", r.created_at AS "at", r.amount, r.balance_after AS "balanceAfter"
                       FROM due_receipts r WHERE r.bill_id = $1 ORDER BY r.id`, [id]),
    ]);
    return { ...b, items, payments, receipts };
  }

  async billPdf(id: number, user: AuthUser) {
    const b = await this.getBill(id);
    const n = await this.nextCopy('bill', b.billNo, user);
    const label = n === 0 ? 'Original for recipient' : `Duplicate copy ${n}`;
    return { name: `${b.billNo.replace(/\//g, '-')}.pdf`, data: await this.pdf.invoice(await this.shop(), b, label) };
  }

  // ---------- Vouchers ----------
  listVouchers(q?: string, from?: string, to?: string) {
    return this.db.query(
      `SELECT v.id, v.voucher_no AS "voucherNo", v.voucher_date AS "voucherDate", v.created_at AS "createdAt", v.seller_name AS "sellerName",
              v.seller_phone AS "sellerPhone", v.id_type AS "idType", mask_id(v.id_type, v.id_number) AS "idNumber", v.payable, v.pay_mode AS "payMode",
              (SELECT sum(fine_wt) FROM voucher_items i WHERE i.voucher_id = v.id) AS "fineWt", c.full_name AS "cashier"
         FROM vouchers v JOIN users c ON c.id = v.cashier_id
        WHERE ($1::text IS NULL OR v.voucher_no ILIKE '%'||$1||'%' OR v.seller_name ILIKE '%'||$1||'%' OR v.seller_phone LIKE '%'||$1||'%' OR regexp_replace(upper(v.id_number), '[^A-Z0-9]', '', 'g') LIKE '%'||regexp_replace(upper($1), '[^A-Z0-9]', '', 'g')||'%')
          AND ($2::date IS NULL OR v.voucher_date >= $2) AND ($3::date IS NULL OR v.voucher_date <= $3)
        ORDER BY v.id DESC LIMIT 1000`,
      [q || null, from || null, to || null],
    );
  }

  async getVoucher(id: number) {
    const v = await this.db.one(
      `SELECT v.id, v.voucher_no AS "voucherNo", v.voucher_date AS "voucherDate", v.created_at AS "createdAt",
              v.seller_name AS "sellerName", v.seller_phone AS "sellerPhone", v.seller_address AS "sellerAddress",
              v.id_type AS "idType", mask_id(v.id_type, v.id_number) AS "idNumber", v.gross_value AS "grossValue", v.less_charges AS "lessCharges",
              v.payable, v.pay_mode AS "payMode", v.reference, v.declaration, encode(v.signature, 'base64') AS signature,
              v.seal, c.full_name AS "cashier", voucher_seal_ok(v.id, $2) AS "sealOk",
              q.quote_no AS "quoteNo", encode(q.seller_photo, 'base64') AS "sellerPhoto", encode(q.id_photo, 'base64') AS "idPhoto",
              pb.full_name AS "pricedBy", ab.full_name AS "approvedBy",
              (SELECT count(*)::int FROM doc_prints d WHERE d.kind = 'voucher' AND d.doc_ref = v.voucher_no) AS "printCount"
         FROM vouchers v JOIN users c ON c.id = v.cashier_id
         LEFT JOIN old_gold_quotes q ON q.id = v.quote_id
         LEFT JOIN users pb ON pb.id = v.priced_by LEFT JOIN users ab ON ab.id = v.approved_by
        WHERE v.id = $1`,
      [id, config.sealKey],
    );
    if (!v) throw new NotFoundException('Voucher not found.');
    const items = await this.db.query(
      `SELECT i.line_no AS "lineNo", i.description, i.purity, o.label AS "purityLabel", i.metal, i.gross_wt AS "grossWt", i.less_wt AS "lessWt",
              i.net_wt AS "netWt", i.touch_pct AS "touchPct", i.fine_wt AS "fineWt", i.rate, i.value
         FROM voucher_items i JOIN old_purities o ON o.code = i.purity WHERE i.voucher_id = $1 ORDER BY i.line_no`, [id]);
    return { ...v, items };
  }

  async voucherPdf(id: number, user: AuthUser) {
    const v = await this.getVoucher(id);
    const n = await this.nextCopy('voucher', v.voucherNo, user);
    const label = n === 0 ? 'Original' : `Duplicate copy ${n}`;
    return { name: `${v.voucherNo.replace(/\//g, '-')}.pdf`, data: await this.pdf.voucher(await this.shop(), v, label) };
  }
}
