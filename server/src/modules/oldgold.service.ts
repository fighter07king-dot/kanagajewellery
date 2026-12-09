import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { config } from '../config';
import { DbService } from '../db/db.service';
import { AuthUser } from '../common/security';

export interface QuoteInput {
  sellerName: string; sellerPhone: string; sellerAddress?: string; idType: string; idNumber: string;
  goldRate?: number | null; silverRate?: number | null; lessCharges?: number | null; priceNote?: string | null;
  items: Array<{ description: string; purity: string; grossWt?: number | null; lessWt?: number | null; touchPct?: number | null }>;
  photo?: string | null; idPhoto?: string | null;
}

/**
 * Turns a camera data URL into bytes. Only JPEG / PNG, checked by the file's own
 * first bytes (not just the label), and never larger than `max`.
 */
export function imageBytes(dataUrl: string | null | undefined, what: string, max = 700_000): Buffer | null {
  if (!dataUrl) return null;
  const m = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) throw new BadRequestException(`The ${what} must be a JPEG or PNG photo.`);
  const b = Buffer.from(m[2], 'base64');
  if (b.length > max) throw new BadRequestException(`The ${what} is too large. Take it again.`);
  const jpeg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  const png = b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (!jpeg && !png) throw new BadRequestException(`The ${what} is not a valid photo.`);
  return b;
}

const SUMMARY = `
  SELECT q.id, q.quote_no AS "quoteNo", q.status, q.seller_name AS "sellerName", q.seller_phone AS "sellerPhone",
         q.id_type AS "idType", mask_id(q.id_type, q.id_number) AS "idNumber", q.fine_wt AS "fineWt", q.payable,
         q.gold_rate AS "goldRate", q.board_gold AS "boardGold", q.silver_rate AS "silverRate", q.board_silver AS "boardSilver",
         q.price_note AS "priceNote", q.created_at AS "createdAt", q.priced_at AS "pricedAt", q.revision,
         q.reject_reason AS "rejectReason", q.cancel_reason AS "cancelReason", q.decided_at AS "decidedAt",
         c.full_name AS "createdBy", q.created_by AS "createdById", coalesce(q.priced_by, q.created_by) AS "pricedById", d.full_name AS "decidedBy",
         (SELECT count(*)::int FROM old_gold_quote_items i WHERE i.quote_id = q.id) AS "itemCount",
         (SELECT count(*)::int FROM jsonb_array_elements(q.checks->'flags') f WHERE f->>'level' IN ('warn','bad')) AS "alerts",
         q.priced_at::date = current_date AS "today", v.voucher_no AS "voucherNo", q.voucher_id AS "voucherId"
    FROM old_gold_quotes q
    JOIN users c ON c.id = q.created_by
    LEFT JOIN users d ON d.id = q.decided_by
    LEFT JOIN vouchers v ON v.id = q.voucher_id`;

@Injectable()
export class OldGoldService {
  constructor(private readonly db: DbService) {}

  list(user: AuthUser, status?: string) {
    const statuses = status ? status.split(',').filter((s) => /^[a-z]+$/.test(s)) : null;
    if (user.role === 'pricing') {
      return this.db.query(`${SUMMARY} WHERE q.created_by = $1 AND ($2::text[] IS NULL OR q.status = ANY($2)) ORDER BY q.id DESC LIMIT 300`, [user.id, statuses]);
    }
    if (user.role === 'cashier') {
      return this.db.query(`${SUMMARY} WHERE q.status = ANY($1) ORDER BY q.id ASC LIMIT 300`, [statuses ?? ['pending', 'approved']]);
    }
    return this.db.query(`${SUMMARY} WHERE ($1::text[] IS NULL OR q.status = ANY($1)) ORDER BY q.id DESC LIMIT 500`, [statuses]);
  }

  async get(user: AuthUser, id: number) {
    const q = await this.db.one(`${SUMMARY} WHERE q.id = $1`, [id]);
    if (!q) throw new NotFoundException('Quote not found.');
    if (user.role === 'pricing' && q.createdById !== user.id) throw new ForbiddenException('You can only open quotes you priced.');
    const [extra, items, history] = await Promise.all([
      this.db.one(
        `SELECT q.seller_address AS "sellerAddress", q.gross_value AS "grossValue", q.less_charges AS "lessCharges",
                encode(q.seller_photo, 'base64') AS "sellerPhoto", encode(q.id_photo, 'base64') AS "idPhoto",
                q.checks AS "checksAtPricing",
                fn_seller_checks(q.seller_name, q.seller_phone, q.id_type, q.id_number, q.id) AS "checks",
                -- the pricing counter re-enters the full ID number when re-pricing; only they and the owner see it in full
                CASE WHEN $2 IN ('admin','pricing') THEN q.id_number ELSE mask_id(q.id_type, q.id_number) END AS "idNumberFull"
           FROM old_gold_quotes q WHERE q.id = $1`, [id, user.role]),
      this.db.query(
        `SELECT i.line_no AS "lineNo", i.description, i.purity, o.label AS "purityLabel", i.metal, i.gross_wt AS "grossWt",
                i.less_wt AS "lessWt", i.net_wt AS "netWt", i.touch_pct AS "touchPct", i.fine_wt AS "fineWt", i.rate, i.value
           FROM old_gold_quote_items i JOIN old_purities o ON o.code = i.purity WHERE i.quote_id = $1 ORDER BY i.line_no`, [id]),
      this.db.query(
        `SELECT a.at, a.action, a.detail, u.full_name AS "user" FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
          WHERE a.entity = 'oldgold' AND a.entity_ref = $1 ORDER BY a.id`, [q.quoteNo]),
    ]);
    return { ...q, ...extra, items, history };
  }

  /** Live check while the pricing employee types the seller's details. */
  checks(name: string, phone: string, idType: string, idNumber: string, exclude: number | null) {
    return this.db.one('SELECT fn_seller_checks($1, $2, $3, $4, $5) AS c', [name, phone, idType, idNumber, exclude]).then((r) => r?.c ?? { flags: [] });
  }

  private payload(d: QuoteInput) {
    const { photo, idPhoto, ...rest } = d;
    return JSON.stringify(rest);
  }

  async create(user: AuthUser, d: QuoteInput) {
    const photo = imageBytes(d.photo, 'seller’s photo');
    if (!photo) throw new BadRequestException('Take the seller’s photo before sending.');
    const idPhoto = imageBytes(d.idPhoto, 'ID card photo');
    const r = await this.db.one<{ id: number }>('SELECT fn_create_ogq($1, $2::jsonb, $3, $4) AS id', [user.id, this.payload(d), photo, idPhoto]);
    return this.get(user, r!.id);
  }

  async revise(user: AuthUser, id: number, d: QuoteInput) {
    const photo = imageBytes(d.photo, 'seller’s photo');
    const idPhoto = imageBytes(d.idPhoto, 'ID card photo');
    await this.db.query('SELECT fn_revise_ogq($1, $2, $3::jsonb, $4, $5)', [user.id, id, this.payload(d), photo, idPhoto]);
    return this.get(user, id);
  }

  async decide(user: AuthUser, id: number, approve: boolean, reason?: string) {
    await this.db.query('SELECT fn_decide_ogq($1, $2, $3, $4)', [user.id, id, approve, reason ?? null]);
    return this.get(user, id);
  }

  async cancel(user: AuthUser, id: number, reason: string) {
    await this.db.query('SELECT fn_cancel_ogq($1, $2, $3)', [user.id, id, reason]);
    return this.get(user, id);
  }

  async pay(user: AuthUser, id: number, d: { payMode: string; reference?: string; declarationAccepted: boolean; signature: string }) {
    const sig = imageBytes(d.signature, 'signature', 400_000);
    if (!sig) throw new BadRequestException('The seller must sign before payment.');
    const { signature, ...rest } = d;
    const r = await this.db.one<{ no: string }>('SELECT fn_pay_ogq($1, $2, $3::jsonb, $4, $5) AS no', [user.id, id, JSON.stringify(rest), sig, config.sealKey]);
    const v = await this.db.one<{ id: number }>('SELECT id FROM vouchers WHERE voucher_no = $1', [r!.no]);
    return { voucherNo: r!.no, voucherId: v!.id };
  }
}
