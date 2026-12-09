import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { config } from '../config';
import { DbService } from '../db/db.service';
import { AuthUser } from '../common/security';

export interface EstimateInput {
  customer: { name: string; phone: string; address?: string; pan?: string | null };
  discount?: number | null;
  rateNote?: string | null;
  items: Array<{ productId?: number | null; description?: string; purity?: string; grossWt?: number | null; stoneWt?: number | null; vaPct?: number | null; making?: number | null; stoneAmount?: number | null; huid?: string | null; rate?: number | null }>;
}

const SUMMARY = `
  SELECT e.id, e.est_no AS "estNo", e.status, e.cust_name AS "customerName", e.cust_phone AS "customerPhone",
         e.grand_total AS "grandTotal", e.net_wt AS "netWt", e.created_at AS "createdAt", e.revision,
         e.taxable, e.cgst + e.sgst AS "gstAmount", round(greatest(e.taxable - e.nongst_discount, 0), 0) AS "nonGstTotal", e.nongst_discount AS "nonGstDiscount",
         e.discount, e.sub_total AS "subTotal",
         e.reject_reason AS "rejectReason", e.decided_at AS "decidedAt",
         c.full_name AS "createdBy", d.full_name AS "decidedBy", b.bill_no AS "billNo", b.id AS "billId",
         (SELECT count(*)::int FROM estimate_items i WHERE i.estimate_id = e.id) AS "itemCount",
         EXISTS (SELECT 1 FROM estimate_items i WHERE i.estimate_id = e.id AND i.rate <> i.board_rate) AS "specialRate",
         tag_charges_lowered(e.id) AS "tagLowered",
         e.rate_note AS "rateNote",
         (SELECT json_build_object('id', cr.id, 'status', cr.status, 'billType', cr.bill_type, 'billTotal', cr.bill_total, 'paidNow', cr.paid_now,
                                   'pending', cr.pending, 'dueDate', cr.due_date, 'note', cr.note, 'decisionNote', cr.decision_note,
                                   'requestedBy', ru.full_name, 'decidedBy', du.full_name, 'requestedAt', cr.requested_at)
            FROM credit_requests cr JOIN users ru ON ru.id = cr.requested_by LEFT JOIN users du ON du.id = cr.decided_by
           WHERE cr.estimate_id = e.id AND cr.status IN ('pending','approved','rejected') ORDER BY cr.id DESC LIMIT 1) AS credit,
         (SELECT json_build_object('openBalance', d.open_balance, 'overdue', d.overdue, 'openBills', d.open_bills) FROM customer_dues(e.customer_id) d) AS "customerDues"
    FROM estimates e
    JOIN users c ON c.id = e.created_by
    LEFT JOIN users d ON d.id = e.decided_by
    LEFT JOIN bills b ON b.id = e.bill_id`;

@Injectable()
export class EstimatesService {
  constructor(private readonly db: DbService) {}

  list(user: AuthUser, status?: string) {
    const statuses = status ? status.split(',') : null;
    if (user.role === 'pricing') {
      return this.db.query(`${SUMMARY} WHERE e.created_by = $1 AND ($2::text[] IS NULL OR e.status = ANY($2)) ORDER BY e.id DESC LIMIT 300`, [user.id, statuses]);
    }
    if (user.role === 'cashier') {
      return this.db.query(`${SUMMARY} WHERE e.status = ANY($1) ORDER BY e.id ASC LIMIT 300`, [statuses ?? ['pending', 'approved']]);
    }
    return this.db.query(`${SUMMARY} WHERE ($1::text[] IS NULL OR e.status = ANY($1)) ORDER BY e.id DESC LIMIT 500`, [statuses]);
  }

  async get(user: AuthUser, id: number) {
    const e = await this.db.one(
      `SELECT e.id, e.est_no AS "estNo", e.status, e.customer_id AS "customerId", e.cust_name AS "customerName", e.cust_phone AS "customerPhone",
              e.cust_address AS "customerAddress", e.cust_pan AS "customerPan", e.gst_pct AS "gstPct", e.discount, e.nongst_discount AS "nonGstDiscount", e.sub_total AS "subTotal",
              e.taxable, e.cgst, e.sgst, e.round_off AS "roundOff", e.grand_total AS "grandTotal", e.net_wt AS "netWt",
              e.created_by AS "createdById", c.full_name AS "createdBy", e.created_at AS "createdAt", d.full_name AS "decidedBy", e.decided_at AS "decidedAt",
              e.reject_reason AS "rejectReason", e.revision, b.bill_no AS "billNo", b.id AS "billId", r.set_at AS "ratesSetAt",
              e.rate_note AS "rateNote", ra.full_name AS "rateApprovedBy", e.rate_approved_at AS "rateApprovedAt"
         FROM estimates e JOIN users c ON c.id = e.created_by LEFT JOIN users d ON d.id = e.decided_by
         LEFT JOIN bills b ON b.id = e.bill_id JOIN metal_rates r ON r.id = e.rate_id LEFT JOIN users ra ON ra.id = e.rate_approved_by
        WHERE e.id = $1`,
      [id],
    );
    if (!e) throw new NotFoundException('Estimate not found.');
    if (user.role === 'pricing' && e.createdById !== user.id) throw new ForbiddenException('You can only open estimates you prepared.');
    const [items, history] = await Promise.all([
      this.db.query(
        `SELECT i.line_no AS "lineNo", i.product_id AS "productId", i.tag, i.description, i.purity, p.label AS "purityLabel", i.huid,
                i.gross_wt AS "grossWt", i.stone_wt AS "stoneWt", i.net_wt AS "netWt", i.board_rate AS "boardRate", i.rate, i.metal_value AS "metalValue",
                i.va_pct AS "vaPct", i.va_amount AS "vaAmount", i.making, i.stone_amount AS "stoneAmount", i.amount,
                pr.va_pct AS "tagVaPct", tag_making(pr, i.net_wt) AS "tagMaking", pr.stone_amount AS "tagStone"
           FROM estimate_items i JOIN purities p ON p.code = i.purity LEFT JOIN products pr ON pr.id = i.product_id
          WHERE i.estimate_id = $1 ORDER BY i.line_no`,
        [id],
      ),
      this.db.query(
        `SELECT a.at, a.action, a.detail, u.full_name AS "user" FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
          WHERE a.entity = 'estimate' AND a.entity_ref = $1 ORDER BY a.id`,
        [e.estNo],
      ),
    ]);
    return { ...e, items, history };
  }

  async create(user: AuthUser, d: EstimateInput) {
    const r = await this.db.one<{ id: number }>('SELECT fn_create_estimate($1, $2::jsonb) AS id', [user.id, JSON.stringify(d)]);
    return this.get(user, r!.id);
  }

  async revise(user: AuthUser, id: number, d: EstimateInput) {
    await this.db.query('SELECT fn_revise_estimate($1, $2, $3::jsonb)', [user.id, id, JSON.stringify(d)]);
    return this.get(user, id);
  }

  async decide(user: AuthUser, id: number, approve: boolean, reason?: string) {
    await this.db.query('SELECT fn_decide_estimate($1, $2, $3, $4)', [user.id, id, approve, reason ?? null]);
    return this.get(user, id);
  }

  /** Owner: approve a special rate or discount as asked, approve with changed rates / discounts, or send back. */
  async decideRate(user: AuthUser, id: number, d: { approve: boolean; rates?: Array<{ lineNo: number; rate: number }>; reason?: string; discount?: number | null; nonGstDiscount?: number | null }) {
    await this.db.query('SELECT fn_decide_rate($1, $2, $3, $4::jsonb, $5, $6, $7)', [
      user.id, id, d.approve, d.rates && d.rates.length ? JSON.stringify(d.rates) : null, d.reason ?? null,
      d.discount == null ? null : String(d.discount), d.nonGstDiscount == null ? null : String(d.nonGstDiscount),
    ]);
    return this.get(user, id);
  }

  async bill(user: AuthUser, id: number, payments: Array<{ mode: string; amount: number; reference?: string }>, billType: 'gst' | 'non_gst' = 'gst') {
    const r = await this.db.one<{ no: string }>('SELECT fn_generate_bill($1, $2, $3::jsonb, $4, $5) AS no', [user.id, id, JSON.stringify(payments), config.sealKey, billType]);
    const b = await this.db.one<{ id: number }>('SELECT id FROM bills WHERE bill_no = $1', [r!.no]);
    return { billNo: r!.no, billId: b!.id, billType };
  }
}
