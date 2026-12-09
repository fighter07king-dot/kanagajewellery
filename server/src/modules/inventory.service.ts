import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { AuthUser } from '../common/security';
import { csvRow, dateOnly } from '../common/format';
import { PdfService, Shop, TagSize } from '../pdf/pdf.service';
import { calibrateJob, normalizeTag, previewPng, printJob, renderTag, renderTestTag, TAG_PRESETS, tagPng, TagSettings } from '../tags/layout';
import { listPrinters, PrinterTarget, sendRaw } from '../tags/printer';

export interface PieceInput {
  category: string; typeId?: number | null; name?: string; purity: string; grossWt: number; stoneWt?: number; vaPct?: number; making?: number; makingMode?: 'fixed' | 'per_g';
  stoneType?: string; stonePcs?: number; stoneAmount?: number; huid?: string; rfid?: string; size?: string; note?: string;
  supplierId?: number | null; supplier?: string;
}
export interface SupplierInput { name: string; code?: string | null; phone?: string; gstin?: string; city?: string; note?: string; active?: boolean }
export interface CategoryInput { code: string; name: string; active?: boolean; sort?: number | null }
export interface TypeInput { category: string; name: string; active?: boolean; sort?: number | null }

const PRODUCT = `
  SELECT p.id, p.tag, p.name, p.category, pc.name AS "categoryName", p.type_id AS "typeId", pt.name AS "typeName", p.purity, pu.label AS "purityLabel", pu.metal,
         p.gross_wt AS "grossWt", p.stone_wt AS "stoneWt", p.gross_wt - p.stone_wt AS "netWt", p.va_pct AS "vaPct",
         p.making, p.making_mode AS "makingMode", p.stone_type AS "stoneType", p.stone_pcs AS "stonePcs", p.stone_amount AS "stoneAmount",
         p.size, p.huid, p.rfid, p.note, p.status, p.created_at AS "createdAt", p.updated_at AS "updatedAt",
         i.inward_no AS "inwardNo", coalesce(sp.name, i.supplier) AS supplier, p.supplier_id AS "supplierId", sp.code AS "supplierCode",
         cu.full_name AS "createdBy", p.withdrawn_at AS "withdrawnAt", wu.full_name AS "withdrawnBy", p.withdrawn_reason AS "withdrawnReason",
         (SELECT count(*)::int FROM doc_prints d WHERE d.kind = 'tag' AND d.doc_ref = p.tag) AS "tagPrints"
    FROM products p JOIN purities pu ON pu.code = p.purity
    LEFT JOIN product_categories pc ON pc.code = p.category
    LEFT JOIN product_types pt ON pt.id = p.type_id
    LEFT JOIN users wu ON wu.id = p.withdrawn_by
    LEFT JOIN stock_inwards i ON i.id = p.inward_id
    LEFT JOIN suppliers sp ON sp.id = p.supplier_id
    LEFT JOIN users cu ON cu.id = p.created_by`;

const SUPPLIER = `
  SELECT s.id, s.name, s.code, s.phone, s.gstin, s.city, s.note, s.active, s.created_at AS "createdAt",
         count(p.id) FILTER (WHERE p.status = 'stock')::int AS "inStock",
         count(p.id) FILTER (WHERE p.status = 'reserved')::int AS reserved,
         count(p.id) FILTER (WHERE p.status = 'sold')::int AS sold,
         count(p.id) FILTER (WHERE p.status = 'withdrawn')::int AS withdrawn,
         count(p.id)::int AS pieces,
         coalesce(sum(p.gross_wt) FILTER (WHERE p.status IN ('stock','reserved')), 0) AS "stockGrossWt",
         (SELECT count(*)::int FROM stock_inwards i WHERE i.supplier_id = s.id) AS inwards,
         (SELECT max(i.inward_date) FROM stock_inwards i WHERE i.supplier_id = s.id) AS "lastInward"
    FROM suppliers s LEFT JOIN products p ON p.supplier_id = s.id`;

const clean = (v?: string | null) => (v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

/** Stock coming in, tagged pieces, RFID links, scanning and tag printing. */
@Injectable()
export class InventoryService {
  constructor(private readonly db: DbService, private readonly pdf: PdfService) {}

  private async shop(): Promise<Shop> {
    return (await this.db.one<Shop>('SELECT shop_name AS "shopName", address, phone, gstin, terms FROM settings WHERE id = 1'))!;
  }

  // ---------- Categories and types ----------
  /** Categories with their types. Pickers get the ones switched on; the Categories page (all) gets every one with counts. */
  categories(all = false) {
    return this.db.query(
      `SELECT c.code, c.name, c.active, c.sort,
              coalesce((SELECT json_agg(json_build_object('id', t.id, 'name', t.name, 'active', t.active, 'sort', t.sort,
                                                          'pieces', (SELECT count(*)::int FROM products p WHERE p.type_id = t.id))
                                        ORDER BY t.sort, lower(t.name))
                          FROM product_types t WHERE t.category = c.code AND ($1 OR t.active)), '[]') AS types,
              (SELECT count(*)::int FROM products p WHERE p.category = c.code AND p.status = 'stock') AS "inStock",
              (SELECT count(*)::int FROM products p WHERE p.category = c.code) AS pieces,
              (SELECT last FROM tag_counters k WHERE k.code = c.code) AS "lastTag"
         FROM product_categories c WHERE $1 OR c.active ORDER BY c.active DESC, c.sort, c.name`, [all]);
  }

  /** Add or change a category. Its code starts the tag numbers, so it can change only while no piece uses it. */
  async saveCategory(user: AuthUser, code: string | null, d: CategoryInput) {
    const name = d.name.replace(/\s+/g, ' ').trim();
    const newCode = d.code.trim().toUpperCase();
    const clash = await this.db.one<{ code: string; name: string }>(
      `SELECT code, name FROM product_categories WHERE (lower(trim(name)) = lower($1) OR code = $2) AND code IS DISTINCT FROM $3 LIMIT 1`, [name, newCode, code]);
    if (clash) throw new ConflictException(clash.name.toLowerCase() === name.toLowerCase() ? `Category “${clash.name}” already exists.` : `Code ${newCode} is already used for ${clash.name}.`);
    if (!code) {
      await this.db.query(`INSERT INTO product_categories(code, name, sort, created_by) VALUES ($1, $2, coalesce($3, (SELECT coalesce(max(sort), 0) + 10 FROM product_categories WHERE code <> 'OT')), $4)`,
        [newCode, name, d.sort ?? null, user.id]);
    } else {
      const cur = await this.db.one<{ code: string }>('SELECT code FROM product_categories WHERE code = $1', [code]);
      if (!cur) throw new NotFoundException('Category not found.');
      if (newCode !== code) {
        const used = await this.db.one('SELECT 1 FROM products WHERE category = $1 UNION ALL SELECT 1 FROM tag_counters WHERE code = $1 LIMIT 1', [code]);
        if (used) throw new BadRequestException(`Code ${code} is already in tag numbers (${code}00001 …) and cannot change. Switch this category off and add a new one instead.`);
      }
      await this.db.query('UPDATE product_categories SET code = $2, name = $3, active = $4, sort = coalesce($5, sort), updated_at = now() WHERE code = $1',
        [code, newCode, name, d.active !== false, d.sort ?? null]);
    }
    await this.db.query('SELECT log_audit($1, $2, $3, $4, $5::jsonb)', [user.id, code ? 'category.update' : 'category.create', 'category', newCode, JSON.stringify(d)]);
    return (await this.categories(true)).find((c: any) => c.code === newCode);
  }

  /** Add or change a type under a category (Ring: Ladies ring, Gents ring …). */
  async saveType(user: AuthUser, id: number | null, d: TypeInput) {
    const name = d.name.replace(/\s+/g, ' ').trim();
    const cat = id
      ? (await this.db.one<{ category: string }>('SELECT category FROM product_types WHERE id = $1', [id]))?.category
      : (await this.db.one<{ code: string }>('SELECT code FROM product_categories WHERE code = $1', [d.category.trim().toUpperCase()]))?.code;
    if (!cat) throw new NotFoundException(id ? 'Type not found.' : 'Category not found.');
    const clash = await this.db.one<{ name: string }>('SELECT name FROM product_types WHERE category = $1 AND lower(trim(name)) = lower($2) AND id IS DISTINCT FROM $3', [cat, name, id]);
    if (clash) throw new ConflictException(`Type “${clash.name}” already exists in this category.`);
    let tid = id;
    if (id) {
      await this.db.query('UPDATE product_types SET name = $2, active = $3, sort = coalesce($4, sort), updated_at = now() WHERE id = $1', [id, name, d.active !== false, d.sort ?? null]);
    } else {
      tid = (await this.db.one<{ id: number }>('INSERT INTO product_types(category, name, sort, created_by) VALUES ($1, $2, coalesce($3, 100), $4) RETURNING id', [cat, name, d.sort ?? null, user.id]))!.id;
    }
    await this.db.query('SELECT log_audit($1, $2, $3, $4, $5::jsonb)', [user.id, id ? 'type.update' : 'type.create', 'category', `${cat} · ${name}`, JSON.stringify(d)]);
    return { id: tid, category: cat, name, active: d.active !== false };
  }

  // ---------- Suppliers ----------
  suppliers(all = false) {
    return this.db.query(`${SUPPLIER} WHERE ($1 OR s.active) GROUP BY s.id ORDER BY s.active DESC, lower(s.name)`, [all]);
  }

  async supplier(id: number) {
    const s = await this.db.one(`${SUPPLIER} WHERE s.id = $1 GROUP BY s.id`, [id]);
    if (!s) throw new NotFoundException('Supplier not found.');
    return s;
  }

  /**
   * Add or change a supplier. The tag code is given automatically (first letter of the name: A, then A1, A2 …); it may be
   * typed in or changed only while no piece from the supplier exists, because it is printed on the tags.
   */
  async saveSupplier(user: AuthUser, id: number | null, d: SupplierInput) {
    const name = d.name.replace(/\s+/g, ' ').trim();
    const code = (d.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '') || null;
    if (code && !/^[A-Z][0-9]{0,3}$/.test(code)) throw new BadRequestException('Tag code: one letter, then up to 3 numbers (A, A1, A12).');
    const clash = await this.db.one<{ id: number; name: string; code: string | null }>(
      `SELECT id, name, code FROM suppliers WHERE (lower(trim(name)) = lower($1) OR ($2::text IS NOT NULL AND code = $2)) AND id IS DISTINCT FROM $3 LIMIT 1`, [name, code, id]);
    if (clash) throw new ConflictException(clash.name.toLowerCase() === name.toLowerCase() ? `Supplier “${clash.name}” already exists.` : `Tag code ${code} is already used for ${clash.name}.`);
    const vals = [name, code, d.phone || '', (d.gstin || '').toUpperCase(), (d.city || '').trim(), (d.note || '').trim()];
    let sid = id;
    if (id) {
      const cur = await this.db.one<{ code: string; used: boolean }>('SELECT code, EXISTS (SELECT 1 FROM products WHERE supplier_id = s.id) AS used FROM suppliers s WHERE id = $1', [id]);
      if (!cur) throw new NotFoundException('Supplier not found.');
      // a code already on tags stays; an empty box keeps the code as it is
      if (cur.used && code && code !== cur.code) throw new BadRequestException(`Tag code ${cur.code} is already printed on this supplier's tags and cannot change.`);
      if (cur.used || code === null) vals[1] = cur.used ? cur.code : null;
      const r = await this.db.one<{ id: number }>(
        `UPDATE suppliers SET name=$2, code=coalesce($3, code), phone=$4, gstin=$5, city=$6, note=$7, active=$8, updated_at=now() WHERE id=$1 RETURNING id`, [id, ...vals, d.active !== false]);
      if (!r) throw new NotFoundException('Supplier not found.');
      // the name on past stock entries follows the supplier list
      await this.db.query('UPDATE stock_inwards SET supplier = $2 WHERE supplier_id = $1 AND supplier <> $2', [id, name]);
    } else {
      sid = (await this.db.one<{ id: number }>(
        `INSERT INTO suppliers(name, code, phone, gstin, city, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [...vals, user.id]))!.id;
    }
    await this.db.query('SELECT log_audit($1, $2, $3, $4, $5::jsonb)', [user.id, id ? 'supplier.update' : 'supplier.create', 'supplier', name, JSON.stringify(d)]);
    return this.supplier(sid!);
  }

  // ---------- Inward ----------
  async inward(user: AuthUser, d: { supplierId?: number | null; supplier?: string; supplierRef?: string; note?: string; date?: string; items: PieceInput[] }) {
    const r = await this.db.one<{ id: number }>('SELECT fn_stock_inward($1, $2::jsonb) AS id', [user.id, JSON.stringify(d)]);
    return this.getInward(r!.id);
  }

  inwards(from?: string, to?: string, supplierId?: number) {
    return this.db.query(
      `SELECT i.id, i.inward_no AS "inwardNo", i.inward_date AS "date", i.supplier, i.supplier_id AS "supplierId", i.supplier_ref AS "supplierRef", i.note, i.created_at AS "createdAt",
              u.full_name AS "createdBy", count(p.id)::int AS pieces, coalesce(sum(p.gross_wt), 0) AS "grossWt",
              coalesce(sum(p.gross_wt - p.stone_wt) FILTER (WHERE pu.metal = 'Gold'), 0) AS "goldNet",
              coalesce(sum(p.gross_wt - p.stone_wt) FILTER (WHERE pu.metal = 'Silver'), 0) AS "silverNet",
              count(p.id) FILTER (WHERE p.status = 'sold')::int AS sold
         FROM stock_inwards i JOIN users u ON u.id = i.created_by
         LEFT JOIN products p ON p.inward_id = i.id LEFT JOIN purities pu ON pu.code = p.purity
        WHERE ($1::date IS NULL OR i.inward_date >= $1) AND ($2::date IS NULL OR i.inward_date <= $2) AND ($3::int IS NULL OR i.supplier_id = $3)
        GROUP BY i.id, u.full_name ORDER BY i.id DESC LIMIT 500`, [from || null, to || null, supplierId || null]);
  }

  async getInward(id: number) {
    const i = await this.db.one(
      `SELECT i.id, i.inward_no AS "inwardNo", i.inward_date AS "date", i.supplier, i.supplier_id AS "supplierId", s.phone AS "supplierPhone",
              i.supplier_ref AS "supplierRef", i.note, i.created_at AS "createdAt", u.full_name AS "createdBy"
         FROM stock_inwards i JOIN users u ON u.id = i.created_by LEFT JOIN suppliers s ON s.id = i.supplier_id WHERE i.id = $1`, [id]);
    if (!i) throw new NotFoundException('Inward entry not found.');
    const items = await this.db.query(`${PRODUCT} WHERE p.inward_id = $1 ORDER BY p.id`, [id]);
    return { ...i, items };
  }

  // ---------- Products ----------
  products(q?: string, status?: string, category?: string, supplierId?: number, typeId?: number) {
    const term = (q || '').trim();
    return this.db.query(
      `${PRODUCT}
        WHERE ($1::text = '' OR p.tag ILIKE '%'||$1||'%' OR p.name ILIKE '%'||$1||'%' OR p.huid ILIKE '%'||$1||'%' OR p.rfid = upper(regexp_replace($1, '[^A-Za-z0-9]', '', 'g'))
                OR coalesce(sp.name, i.supplier, '') ILIKE '%'||$1||'%')
          AND ($2::text IS NULL OR p.status = $2) AND ($3::text IS NULL OR p.category = $3) AND ($4::int IS NULL OR p.supplier_id = $4)
          AND ($5::int IS NULL OR p.type_id = $5)
        ORDER BY (p.status = 'stock') DESC, p.id DESC LIMIT 2000`,
      [term, status || null, category || null, supplierId || null, typeId || null]);
  }

  async product(id: number) {
    const p = await this.db.one(`${PRODUCT} WHERE p.id = $1`, [id]);
    if (!p) throw new NotFoundException('Item not found.');
    return p;
  }

  /** Add one piece outside an inward entry (owner corrections, old stock), or correct a piece that is still in stock. */
  async saveProduct(user: AuthUser, id: number | null, d: PieceInput & { tag?: string }) {
    if ((d.stoneWt || 0) >= d.grossWt) throw new BadRequestException('Stone weight must be less than gross weight.');
    const rfid = clean(d.rfid) || null, huid = clean(d.huid) || null;
    if (rfid && !/^[A-Z0-9]{4,64}$/.test(rfid)) throw new BadRequestException('RFID tag ID looks wrong.');
    if (rfid) {
      const other = await this.db.one<{ tag: string }>('SELECT tag FROM products WHERE rfid = $1 AND id IS DISTINCT FROM $2', [rfid, id]);
      if (other) throw new ConflictException(`That RFID tag is already linked to ${other.tag}.`);
    }
    if (huid) {
      const other = await this.db.one<{ tag: string }>(`SELECT tag FROM products WHERE huid = $1 AND status IN ('stock','reserved') AND id IS DISTINCT FROM $2`, [huid, id]);
      if (other) throw new ConflictException(`HUID ${huid} is already on ${other.tag}, which is in stock.`);
    }
    const before = id ? await this.db.one<{ category: string | null; typeId: number | null }>('SELECT category, type_id AS "typeId" FROM products WHERE id = $1', [id]) : null;
    if (id && !before) throw new NotFoundException('Item not found.');
    const code = (d.category || '').trim().toUpperCase();
    const typeId = d.typeId || null;
    let catName = '', typeName = '';
    if (code) {
      const cat = await this.db.one<{ name: string; active: boolean }>('SELECT name, active FROM product_categories WHERE code = $1', [code]);
      if (!cat) throw new BadRequestException('Choose the category.');
      // a category that is switched off can stay on pieces that already have it, but is not used for new ones
      if (!cat.active && before?.category !== code) throw new BadRequestException(`Category ${cat.name} is switched off. Turn it back on under Categories first.`);
      catName = cat.name;
      if (typeId) {
        const t = await this.db.one<{ name: string; active: boolean }>('SELECT name, active FROM product_types WHERE id = $1 AND category = $2', [typeId, code]);
        if (!t) throw new BadRequestException(`Choose a type of ${cat.name}.`);
        if (!t.active && before?.typeId !== typeId) throw new BadRequestException(`Type ${t.name} is switched off. Turn it back on under Categories first.`);
        typeName = t.name;
      } else if ((!id || before?.category !== code) && await this.db.one('SELECT 1 FROM product_types WHERE category = $1 AND active LIMIT 1', [code])) {
        throw new BadRequestException(`Choose the type of ${cat.name}.`);
      }
    } else if (typeId) {
      throw new BadRequestException('Choose the category first.');
    } else if (!id && !clean(d.tag)) {
      throw new BadRequestException('Choose the category (the tag number is made from it), or type a tag number.');
    }
    const name = (d.name || '').trim() || typeName || catName;
    if (!name) throw new BadRequestException('Enter the item name.');
    // supplier: chosen from the list, or a new name (added to the list); required for new pieces
    const supplierGiven = !!d.supplierId || !!(d.supplier || '').trim();
    if (!id && !supplierGiven) throw new BadRequestException('Choose the supplier who brought this piece.');
    const supplierId = supplierGiven
      ? (await this.db.one<{ id: number }>('SELECT (supplier_for($1, $2, $3)).id AS id', [user.id, d.supplierId ? String(d.supplierId) : null, d.supplier || null]))!.id
      : null;
    const vals = [name, d.purity, d.grossWt, d.stoneWt || 0, d.vaPct || 0, d.making || 0, d.makingMode || 'fixed', huid,
      code || null, (d.stoneType || '').trim(), d.stonePcs || 0, d.stoneAmount || 0, (d.size || '').trim(), rfid, (d.note || '').trim(), typeId];
    if (id) {
      const p = await this.db.one<{ status: string; tag: string }>('SELECT status, tag FROM products WHERE id = $1', [id]);
      if (!p) throw new NotFoundException('Item not found.');
      if (p.status !== 'stock') throw new BadRequestException(`Tag ${p.tag} is ${p.status} – its details are locked.`);
      await this.db.query(
        `UPDATE products SET name=$2, purity=$3, gross_wt=$4, stone_wt=$5, va_pct=$6, making=$7, making_mode=$8, huid=$9, category=$10,
                stone_type=$11, stone_pcs=$12, stone_amount=$13, size=$14, rfid=$15, note=$16, type_id=$17, supplier_id=coalesce($18, supplier_id), updated_at=now() WHERE id=$1`, [id, ...vals, supplierId]);
      await this.audit(user, 'product.update', p.tag, d);
      return this.product(id);
    }
    let tag = clean(d.tag);
    if (tag) {
      if (tag.length < 2 || tag.length > 30) throw new BadRequestException('Tag number must be 2 to 30 letters/numbers.');
      if (await this.db.one('SELECT 1 FROM products WHERE tag = $1', [tag])) throw new ConflictException('That tag number already exists.');
    } else {
      tag = (await this.db.one<{ t: string }>('SELECT next_tag($1) AS t', [code]))!.t;
    }
    const r = await this.db.one<{ id: number }>(
      `INSERT INTO products(tag, name, purity, gross_wt, stone_wt, va_pct, making, making_mode, huid, category, stone_type, stone_pcs, stone_amount,
                            size, rfid, note, type_id, created_by, supplier_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING id`, [tag, ...vals, user.id, supplierId]);
    await this.audit(user, 'product.create', tag, d);
    return this.product(r!.id);
  }

  async linkRfid(user: AuthUser, id: number, rfidRaw: string) {
    const rfid = clean(rfidRaw) || null;
    if (rfid && !/^[A-Z0-9]{4,64}$/.test(rfid)) throw new BadRequestException('RFID tag ID looks wrong.');
    const p = await this.db.one<{ tag: string; status: string }>('SELECT tag, status FROM products WHERE id = $1', [id]);
    if (!p) throw new NotFoundException('Item not found.');
    if (p.status !== 'stock') throw new BadRequestException(`Tag ${p.tag} is ${p.status} – its details are locked.`);
    if (rfid) {
      const other = await this.db.one<{ tag: string }>('SELECT tag FROM products WHERE rfid = $1 AND id <> $2', [rfid, id]);
      if (other) throw new ConflictException(`That RFID tag is already linked to ${other.tag}.`);
    }
    await this.db.query('UPDATE products SET rfid = $2, updated_at = now() WHERE id = $1', [id, rfid]);
    await this.audit(user, rfid ? 'product.rfid' : 'product.rfid_remove', p.tag, { rfid });
    return this.product(id);
  }

  /** Stock is never deleted: a wrong entry or a piece sent back is withdrawn with a reason, and can be brought back. */
  async withdraw(user: AuthUser, id: number, reason: string) {
    await this.db.query('SELECT fn_withdraw_piece($1, $2, $3)', [user.id, id, reason]);
    return this.product(id);
  }

  async restore(user: AuthUser, id: number) {
    await this.db.query('SELECT fn_restore_piece($1, $2)', [user.id, id]);
    return this.product(id);
  }

  /**
   * Scan: the code from a barcode gun, phone camera or RFID reader. Matches the tag number, the RFID tag ID or the HUID,
   * and prices the piece at today's board rate with its stored VA, making and stone value.
   */
  async scan(code: string) {
    const c = clean(code);
    if (c.length < 2) throw new BadRequestException('Scan or type a tag number.');
    const p = await this.db.one(`${PRODUCT} WHERE p.tag = $1 OR p.rfid = $1 OR p.huid = $1 ORDER BY (p.tag = $1) DESC, (p.status = 'stock') DESC LIMIT 1`, [c]);
    if (!p) throw new NotFoundException(`No piece with tag, RFID or HUID “${c}”.`);
    const matchedBy = p.tag === c ? 'tag' : p.rfid === c ? 'rfid' : 'huid';
    return { product: p, matchedBy, available: p.status === 'stock', price: await this.priceOf(p) };
  }

  /** Price of a piece at today's board rate with its stored VA, making and stone value (null if rates are not set). */
  private async priceOf(p: any) {
    const r = await this.db.one<{ rate: number; gst: number }>(
      `SELECT rate_of(current_rates(), $1) AS rate, (SELECT gst_pct FROM settings WHERE id = 1) AS gst`, [p.purity]);
    const rate = Number(r?.rate || 0), gst = Number(r?.gst || 0);
    const net = Number(p.netWt);
    const metal = r2(net * rate), va = r2(metal * Number(p.vaPct) / 100);
    const making = r2(p.makingMode === 'per_g' ? Number(p.making) * net : Number(p.making));
    const stone = Number(p.stoneAmount);
    const amount = r2(metal + va + making + stone);
    const half = r2(amount * gst / 200);
    const total = Math.round(amount + 2 * half);
    return rate > 0 ? { rate, metal, va, making, stone, amount, gstPct: gst, gst: r2(2 * half), total, nonGstTotal: Math.round(amount) } : null;
  }

  /** Price slip PDF (80 mm) for a piece, at today's rate. */
  async priceSlip(user: AuthUser, id: number) {
    const p = await this.product(id);
    const data = await this.pdf.priceSlip(await this.shop(), p, await this.priceOf(p), user.name, new Date());
    return { name: `price-${p.tag}.pdf`, data };
  }

  // ---------- Tags ----------
  private async tagRows(ids: number[]) {
    if (!ids.length) throw new BadRequestException('Choose the tags to print.');
    if (ids.length > 500) throw new BadRequestException('Print at most 500 tags at a time.');
    const rows = await this.db.query(`${PRODUCT} WHERE p.id = ANY($1::int[]) ORDER BY array_position($1::int[], p.id)`, [ids]);
    if (!rows.length) throw new NotFoundException('Tags not found.');
    return rows;
  }
  private logTagPrints(user: AuthUser, rows: any[]) {
    return this.db.query(`INSERT INTO doc_prints(kind, doc_ref, printed_by) SELECT 'tag', t, $2 FROM unnest($1::text[]) t`, [rows.map((x) => x.tag), user.id]);
  }
  private shortName(shop: Shop) {
    return (shop.shopName || '').toUpperCase().replace(/[^A-Z0-9 &.-]/g, '').split(/\s+/).filter(Boolean)[0] || '';
  }

  async tagsPdf(user: AuthUser, ids: number[], size: TagSize | 'jewel', showCharges?: boolean) {
    const rows = await this.tagRows(ids);
    await this.logTagPrints(user, rows);
    const shop = await this.shop();
    let data: Buffer;
    if (size === 'jewel') {
      const s = this.withCharges(await this.tagSettings(), showCharges);
      data = await this.pdf.bitmapTags(rows.map((p) => tagPng(renderTag(s, p, this.shortName(shop)).bmp)), s.widthMm, s.heightMm);
    } else {
      data = await this.pdf.tags(shop, rows, size, !!showCharges, (await this.tagSettings()).fields.supplier);
    }
    return { name: `tags-${rows.length === 1 ? rows[0].tag : `${rows.length}`}.pdf`, data };
  }

  /** Tag printer settings (shape, size, printer). */
  async tagSettings(): Promise<TagSettings> {
    const r = await this.db.one<{ t: any }>('SELECT tag_printer AS t FROM settings WHERE id = 1');
    return normalizeTag(r?.t || {});
  }
  async tagPrinterInfo() {
    return { settings: await this.tagSettings(), presets: TAG_PRESETS, platform: process.platform };
  }
  /**
   * Settings as sent, except that only the owner may change how the printer is connected (printer name / address):
   * a printer name can also be a network path, so it stays an owner decision.
   */
  private async settingsFor(user: AuthUser, raw: unknown): Promise<TagSettings> {
    let s: TagSettings;
    try { s = normalizeTag(raw ?? (await this.tagSettings())); } catch (e: any) { throw new BadRequestException(e.message); }
    if (user.role === 'admin') return s;
    const cur = await this.tagSettings();
    return { ...s, connection: cur.connection, printerName: cur.printerName, host: cur.host, port: cur.port };
  }

  async saveTagSettings(user: AuthUser, raw: unknown) {
    const s = await this.settingsFor(user, raw);
    await this.db.query('UPDATE settings SET tag_printer = $1::jsonb, updated_at = now() WHERE id = 1', [JSON.stringify(s)]);
    await this.db.query('SELECT log_audit($1, $2, $3, $4, $5::jsonb)', [user.id, 'settings.tag_printer', 'settings', 'tag printer', JSON.stringify(s)]);
    return this.tagPrinterInfo();
  }
  private withCharges(s: TagSettings, showCharges?: boolean) {
    return showCharges == null ? s : { ...s, fields: { ...s.fields, va: showCharges, making: showCharges } };
  }

  /** On-screen preview of a tag with the given (unsaved) settings. Uses the piece asked for, or the newest piece. */
  async tagPreview(raw: unknown, productId?: number, test = false) {
    let s: TagSettings;
    try { s = normalizeTag(raw ?? (await this.tagSettings())); } catch (e: any) { throw new BadRequestException(e.message); }
    const shop = this.shortName(await this.shop());
    let p: any = productId ? await this.db.one(`${PRODUCT} WHERE p.id = $1`, [productId]) : await this.db.one(`${PRODUCT} WHERE p.status <> 'sold' ORDER BY p.id DESC LIMIT 1`);
    p = p || { tag: 'RG00001', name: 'Ladies ring', categoryName: 'Ring', purity: '22K', grossWt: 4.25, stoneWt: 0.15, netWt: 4.1, stoneType: 'CZ', stonePcs: 12, vaPct: 12, making: 450, makingMode: 'fixed', size: '14', huid: 'AB12CD', supplierCode: 'A' };
    const r = test ? renderTestTag(s, shop) : renderTag(s, p, shop);
    return {
      png: previewPng(r, 4).toString('base64'), tag: test ? 'TEST01' : p.tag, widthDots: r.w, heightDots: r.h, dpi: s.dpi,
      barWidthMm: r.module ? Math.round((r.module * 25.4 * 1000) / s.dpi) / 1000 : null, warnings: r.warnings,
    };
  }

  /** Printer commands for the chosen tags (for the direct print, or to download and send by hand). */
  async tagJob(ids: number[], showCharges?: boolean) {
    const rows = await this.tagRows(ids);
    const s = this.withCharges(await this.tagSettings(), showCharges);
    const shop = this.shortName(await this.shop());
    return { rows, s, data: printJob(s, rows.map((p) => renderTag(s, p, shop).bmp)) };
  }

  async printTags(user: AuthUser, ids: number[], showCharges?: boolean) {
    const { rows, s, data } = await this.tagJob(ids, showCharges);
    const t = this.target(s, 'No tag printer is connected to the server. Print the PDF instead, or set up the printer under Tag printer.');
    try { await sendRaw(t, data, `Kanaga tags (${rows.length})`); } catch (e: any) { throw new BadRequestException(e.message); }
    await this.logTagPrints(user, rows);
    return { printed: rows.length, copies: s.copies, printer: s.connection === 'network' ? `${s.host}:${s.port}` : s.printerName };
  }

  async tagPrn(user: AuthUser, ids: number[], showCharges?: boolean) {
    const { rows, s, data } = await this.tagJob(ids, showCharges);
    await this.logTagPrints(user, rows);
    return { name: `tags-${rows.length === 1 ? rows[0].tag : rows.length}.${s.language === 'zpl' ? 'zpl' : 'prn'}`, data };
  }

  async testPrint(user: AuthUser, raw?: unknown) {
    const s = await this.settingsFor(user, raw);
    const t = this.target(s);
    const r = renderTestTag(s, this.shortName(await this.shop()));
    try { await sendRaw(t, printJob(s, [r.bmp]), 'Kanaga test tag'); } catch (e: any) { throw new BadRequestException(e.message); }
    return { ok: true };
  }

  async calibrate(user: AuthUser, raw?: unknown) {
    const s = await this.settingsFor(user, raw);
    const t = this.target(s);
    try { await sendRaw(t, calibrateJob(s), 'Kanaga calibrate'); } catch (e: any) { throw new BadRequestException(e.message); }
    return { ok: true };
  }

  private target(s: TagSettings, msg = 'Choose how the printer is connected first.'): PrinterTarget {
    if (s.connection === 'pdf') throw new BadRequestException(msg);
    return { connection: s.connection, printerName: s.printerName, host: s.host, port: s.port };
  }

  async printers() {
    try { return await listPrinters(); } catch (e: any) { throw new BadRequestException(`Could not list the printers: ${e.message}`); }
  }

  async stockCsv() {
    const rows = await this.products(undefined, 'stock');
    const out = [csvRow(['Tag', 'RFID', 'Category', 'Type', 'Name', 'Purity', 'Gross wt (g)', 'Stone wt (g)', 'Net wt (g)', 'Stone', 'Stone pcs', 'Stone value', 'VA %', 'Making', 'Making per', 'Size', 'HUID', 'Inward', 'Supplier', 'Supplier code', 'Added on']),
      ...rows.map((p) => csvRow([p.tag, p.rfid || '', p.categoryName || '', p.typeName || '', p.name, p.purityLabel, p.grossWt, p.stoneWt, p.netWt, p.stoneType, p.stonePcs || '', p.stoneAmount,
        p.vaPct, p.making, p.makingMode === 'per_g' ? 'gram' : 'piece', p.size, p.huid || '', p.inwardNo || '', p.supplier || '', p.supplierCode || '', dateOnly(p.createdAt)]))];
    return { name: 'stock-in-hand.csv', data: '﻿' + out.join('\r\n') };
  }

  private audit(user: AuthUser, action: string, ref: string, detail: unknown = {}) {
    return this.db.query('SELECT log_audit($1, $2, $3, $4, $5::jsonb)', [user.id, action, 'product', ref, JSON.stringify(detail)]);
  }
}
