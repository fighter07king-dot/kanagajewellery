import { Injectable } from '@nestjs/common';
import { degrees, PDFDocument, PDFFont, PDFImage, PDFPage, rgb, RGB, StandardFonts } from 'pdf-lib';
import { dateOnly, dateTime, inr, rupeesInWords, weight } from '../common/format';
import { CREST_DARK_PNG, CREST_LIGHT_PNG } from './brand-assets';
import { code128Bars } from '../common/code128';

/* Brand colours – classic gold & white: deep-gold letterhead on white paper, cream fills, thin gold rules. */
const PRIMARY = rgb(138 / 255, 106 / 255, 18 / 255);  // #8A6A12 antique gold – bands, headings
const ACCENT = rgb(1, 1, 1);                          // white on gold
const DEEP = rgb(184 / 255, 144 / 255, 42 / 255);     // #B8902A – rules, ticks, thank-you line
const SOFT = rgb(251 / 255, 245 / 255, 228 / 255);    // #FBF5E4 cream fill
const ZEBRA = rgb(1, 0.993, 0.972);
const INK = rgb(0.14, 0.11, 0.06);
const MUTED = rgb(0.42, 0.38, 0.28);
const LINE = rgb(0.9, 0.85, 0.72);
const GRID = rgb(0.86, 0.79, 0.6);
const ON_PRIMARY = rgb(0.98, 0.94, 0.82);
const WHITE = rgb(1, 1, 1);
const W = 595.28, H = 841.89, L = 34, R = W - 34;
/** Lowest baseline the item table may reach before it continues on a new page. */
const TABLE_LIMIT = H - 120;
/** HSN for articles of jewellery of precious metal (gold and silver jewellery). */
const HSN_JEWELLERY = '7113';

/** Standard PDF fonts only cover Western characters; anything else prints as '?'. */
function clean(s: unknown): string {
  return String(s ?? '')
    .replace(/₹/g, 'Rs.')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[−]/g, '-')
    .replace(/[^\n\x20-\x7E -ÿ–—•]/g, '?');
}

interface Fonts { r: PDFFont; b: PDFFont; serif: PDFFont; italic: PDFFont }
interface Crest { light: PDFImage; dark: PDFImage }
interface TextOpts { size?: number; bold?: boolean; font?: PDFFont; color?: RGB; align?: 'left' | 'right' | 'center'; spacing?: number }
interface Col { h: string; w: number; a?: 'r' | 'c' }

class Sheet {
  page!: PDFPage;
  /** Draws the slim header on pages 2, 3 … */
  onNewPage?: (s: Sheet) => number;
  constructor(readonly doc: PDFDocument, readonly f: Fonts, readonly crest: Crest, private readonly watermark?: string) { this.addPage(); }

  addPage(): number {
    this.page = this.doc.addPage([W, H]);
    // Faint crest in the middle of every page, and DUPLICATE across reprints.
    const cw = 330, ch = cw * (this.crest.dark.height / this.crest.dark.width);
    this.page.drawImage(this.crest.dark, { x: (W - cw) / 2, y: (H - ch) / 2 - 30, width: cw, height: ch, opacity: 0.06 });
    if (this.watermark) {
      this.page.drawText(this.watermark, { x: 120, y: 250, size: 80, font: this.f.b, color: rgb(0.88, 0.88, 0.88), opacity: 0.55, rotate: degrees(38) });
    }
    return this.onNewPage ? this.onNewPage(this) : 40;
  }
  width(s: unknown, size: number, font: PDFFont, spacing = 0) {
    const t = clean(s);
    return font.widthOfTextAtSize(t, size) + spacing * Math.max(0, t.length - 1);
  }
  /** y is the text baseline measured from the top of the page. */
  text(s: unknown, x: number, y: number, o: TextOpts = {}) {
    const size = o.size ?? 9, font = o.font ?? (o.bold ? this.f.b : this.f.r), t = clean(s), sp = o.spacing ?? 0;
    const w = this.width(t, size, font, sp);
    let xx = o.align === 'right' ? x - w : o.align === 'center' ? x - w / 2 : x;
    if (!sp) { this.page.drawText(t, { x: xx, y: H - y, size, font, color: o.color ?? INK }); return; }
    for (const ch of t) {
      this.page.drawText(ch, { x: xx, y: H - y, size, font, color: o.color ?? INK });
      xx += font.widthOfTextAtSize(ch, size) + sp;
    }
  }
  rect(x: number, y: number, w: number, h: number, fill?: RGB, border?: RGB, bw = 0.7) {
    this.page.drawRectangle({ x, y: H - y - h, width: w, height: h, color: fill, borderColor: border, borderWidth: border ? bw : 0 });
  }
  line(x1: number, y1: number, x2: number, y2: number, color = LINE, thickness = 0.6) {
    this.page.drawLine({ start: { x: x1, y: H - y1 }, end: { x: x2, y: H - y2 }, color, thickness });
  }
  wrap(s: unknown, width: number, size = 9, font = this.f.r): string[] {
    const out: string[] = [];
    for (const para of clean(s).split('\n')) {
      let cur = '';
      for (const word of para.split(/\s+/)) {
        const next = cur ? `${cur} ${word}` : word;
        if (font.widthOfTextAtSize(next, size) <= width || !cur) cur = next;
        else { out.push(cur); cur = word; }
      }
      out.push(cur);
    }
    return out;
  }
  kv(x: number, y: number, rows: [string, unknown][], valueWidth: number, labelWidth = 62): number {
    for (const [k, v] of rows) {
      this.text(k, x, y, { size: 8.5, color: MUTED });
      const lines = this.wrap(v, valueWidth, 8.5);
      lines.forEach((ln, i) => this.text(ln, x + labelWidth, y + i * 11, { size: 8.5, bold: i === 0 && k === rows[0][0] }));
      y += 11 * Math.max(1, lines.length) + 2.5;
    }
    return y;
  }
  /** Small capitalised heading with a gold tick, used above every block. */
  label(t: string, x: number, y: number) {
    this.rect(x, y - 7, 2.2, 8, DEEP);
    this.text(t, x + 6, y, { size: 7.5, bold: true, color: INK, spacing: 0.6 });
  }
  /** Ruled table in the classic bill style: cream heading row, gold grid lines. `totalRow` is drawn bold on cream after the rows. */
  table(y: number, cols: Col[], rows: string[][], boldLast = true, totalRow?: string[]): number {
    const total = cols.reduce((a, c) => a + c.w, 0);
    const vlines = (y1: number, y2: number) => {
      let x = L;
      this.line(x, y1, x, y2, GRID, 0.6);
      cols.forEach((c) => { x += c.w; this.line(x, y1, x, y2, GRID, 0.6); });
    };
    const head = () => {
      const hh = 22;
      this.rect(L, y, total, hh, SOFT);
      this.line(L, y, L + total, y, PRIMARY, 1.1);
      let x = L;
      cols.forEach((c) => {
        const tx = c.a === 'r' ? x + c.w - 4 : c.a === 'c' ? x + c.w / 2 : x + 4;
        const parts = this.wrap(c.h, c.w - 6, 7, this.f.b);
        parts.slice(0, 2).forEach((pt, k) => this.text(pt, tx, y + (parts.length > 1 ? 9 : 14) + k * 8, { size: 7, bold: true, color: PRIMARY, align: c.a === 'r' ? 'right' : c.a === 'c' ? 'center' : 'left' }));
        x += c.w;
      });
      vlines(y, y + hh);
      this.line(L, y + hh, L + total, y + hh, PRIMARY, 0.8);
      y += hh;
    };
    head();
    const drawRow = (r: string[], ri: number, isTotal: boolean) => {
      // First paragraph of a cell is the value; later paragraphs (after \n) are smaller grey detail lines.
      const lines = r.map((v, i) => String(v ?? '').split('\n').flatMap((para, pi) =>
        this.wrap(para, cols[i].w - 8, pi ? 7 : 8).map((t) => ({ t, sub: pi > 0 }))));
      const h = Math.max(...lines.map((l) => l.length)) * 10.5 + 9;
      if (y + h > TABLE_LIMIT) { y = this.addPage(); head(); }
      if (isTotal) this.rect(L, y, total, h, SOFT);
      else if (ri % 2 === 1) this.rect(L, y, total, h, ZEBRA);
      let x = L;
      cols.forEach((c, i) => {
        const last = boldLast && i === cols.length - 1;
        lines[i].forEach((ln, k) => {
          const tx = c.a === 'r' ? x + c.w - 4 : c.a === 'c' ? x + c.w / 2 : x + 4;
          this.text(ln.t, tx, y + 13 + k * 10.5, { size: ln.sub ? 7 : 8, bold: (last || isTotal) && !ln.sub, color: ln.sub ? MUTED : INK, align: c.a === 'r' ? 'right' : c.a === 'c' ? 'center' : 'left' });
        });
        x += c.w;
      });
      vlines(y, y + h);
      this.line(L, y + h, L + total, y + h, isTotal ? PRIMARY : GRID, isTotal ? 1.1 : 0.5);
      y += h;
    };
    rows.forEach((r, ri) => drawRow(r, ri, false));
    if (totalRow) drawRow(totalRow, 0, true);
    else this.line(L, y, L + total, y, PRIMARY, 1);
    return y;
  }
  /** Right-hand totals block ending in a gold band with the grand total in white. */
  totals(y: number, rows: [string, string][], grandLabel: string, grand: string, x = R - 222): number {
    for (const [k, v] of rows) {
      this.text(k, x + 8, y, { size: 9, color: MUTED });
      this.text(v, R - 8, y, { size: 9, align: 'right' });
      y += 15;
    }
    y += 2;
    this.rect(x, y - 2, R - x, 30, PRIMARY);
    this.rect(x, y - 2, 3, 30, ACCENT);
    this.text(grandLabel, x + 12, y + 17, { size: 9.5, bold: true, color: ACCENT, spacing: 0.6 });
    this.text(grand, R - 9, y + 18, { size: 13, bold: true, color: ACCENT, align: 'right' });
    return y + 30;
  }
}

export interface Shop { shopName: string; address: string; phone: string; gstin: string; terms: string }
/** tag = 95×12 mm jewellery (dumbbell) tag · label = 50×25 mm · a4 = A4 sheet of 21 labels (63.5×38.1 mm, 3×7). */
export type TagSize = 'tag' | 'label' | 'a4';
const MM = 72 / 25.4;

@Injectable()
export class PdfService {
  private async start(title: string, watermark?: string) {
    const doc = await PDFDocument.create();
    doc.setTitle(title); doc.setCreator('Kanaga Jewellers Billing'); doc.setProducer('Kanaga Jewellers Billing');
    const f: Fonts = {
      r: await doc.embedFont(StandardFonts.Helvetica),
      b: await doc.embedFont(StandardFonts.HelveticaBold),
      serif: await doc.embedFont(StandardFonts.TimesRomanBold),
      italic: await doc.embedFont(StandardFonts.TimesRomanItalic),
    };
    const crest: Crest = {
      light: await doc.embedPng(Buffer.from(CREST_LIGHT_PNG, 'base64')),
      dark: await doc.embedPng(Buffer.from(CREST_DARK_PNG, 'base64')),
    };
    return { doc, s: new Sheet(doc, f, crest, watermark) };
  }

  /** Classic white letterhead: deep-gold crest, shop name in serif gold, address, GSTIN and a double gold rule. Returns the y below it. */
  private header(s: Sheet, shop: Shop, title: string, copyLabel: string, docRef: string): number {
    const band = 122;
    s.rect(0, 0, W, 6, PRIMARY);
    const ch = 50, cw = ch * (s.crest.dark.width / s.crest.dark.height);
    s.page.drawImage(s.crest.dark, { x: (W - cw) / 2, y: H - 14 - ch, width: cw, height: ch });
    s.text(shop.shopName.toUpperCase(), W / 2, 86, { size: 20, font: s.f.serif, color: PRIMARY, align: 'center', spacing: 2.4 });
    const addr = [shop.address, shop.phone ? `Ph: ${shop.phone}` : ''].filter(Boolean).join('   |   ');
    if (addr) s.text(s.wrap(addr, W - 2 * L, 8.5)[0], W / 2, 100, { size: 8.5, color: MUTED, align: 'center' });
    if (shop.gstin) s.text(`GSTIN: ${shop.gstin}`, W / 2, 112, { size: 8, bold: true, color: INK, align: 'center', spacing: 0.4 });
    s.line(L, band - 2, R, band - 2, PRIMARY, 1.6);
    s.line(L, band + 1.5, R, band + 1.5, DEEP, 0.5);

    // Title row: document name centred like a printed bill book, copy label on the right.
    const ty = band + 24;
    s.text(title, W / 2, ty, { size: 13, font: s.f.serif, color: INK, align: 'center', spacing: 1.6 });
    const lbl = copyLabel.toUpperCase(), lw = s.width(lbl, 6.5, s.f.b, 0.5) + 16;
    s.rect(R - lw, ty - 11, lw, 15, copyLabel.startsWith('Original') ? SOFT : undefined, DEEP, 0.8);
    s.text(lbl, R - lw / 2, ty - 1, { size: 6.5, bold: true, color: PRIMARY, align: 'center', spacing: 0.5 });
    s.text(docRef, L, ty - 1, { size: 8, bold: true, color: MUTED });

    // Pages 2+ get a slim header so a loose page is still identifiable.
    s.onNewPage = (p) => {
      p.rect(0, 0, W, 4, PRIMARY);
      const h2 = 22, w2 = h2 * (p.crest.dark.width / p.crest.dark.height);
      p.page.drawImage(p.crest.dark, { x: L, y: H - 10 - h2, width: w2, height: h2 });
      p.text(shop.shopName.toUpperCase(), L + w2 + 10, 25, { size: 11, font: p.f.serif, color: PRIMARY, spacing: 1.2 });
      p.text(`${title}  ${docRef}  (continued)`, R, 25, { size: 8, color: MUTED, align: 'right' });
      p.line(L, 38, R, 38, PRIMARY, 1.2);
      p.line(L, 40.5, R, 40.5, DEEP, 0.4);
      return 58;
    };
    return ty + 14;
  }

  /** Two framed boxes side by side, each with a heading strip. Returns the y below them. */
  private infoBoxes(s: Sheet, y: number, left: { title: string; rows: [string, unknown][]; photo?: PDFImage | null }, right: { title: string; rows: [string, unknown][] }): number {
    const gap = 10, lw = 300, rx = L + lw + gap, rw = R - rx;
    const pw = 56, ph = 68; // passport-size photo inside the left box
    const leftEnd = s.kv(L + 9, y + 28, left.rows, lw - 82 - (left.photo ? pw + 10 : 0));
    const rightEnd = s.kv(rx + 9, y + 28, right.rows, rw - 76, 58);
    const h = Math.max(leftEnd, rightEnd, left.photo ? y + 22 + ph + 8 : 0) - y + 2;
    if (left.photo) {
      const px = L + lw - pw - 8, py = y + 22;
      const dims = left.photo.scaleToFit(pw, ph);
      s.rect(px - 1, py - 1, pw + 2, ph + 2, undefined, DEEP, 0.8);
      s.page.drawImage(left.photo, { x: px + (pw - dims.width) / 2, y: H - py - ph + (ph - dims.height) / 2, width: dims.width, height: dims.height });
    }
    for (const [x, w, t] of [[L, lw, left.title], [rx, rw, right.title]] as [number, number, string][]) {
      s.rect(x, y, w, h, undefined, LINE);
      s.rect(x, y, w, 17, SOFT);
      s.line(x, y + 17, x + w, y + 17, LINE);
      s.label(t, x + 8, y + 12);
    }
    return y + h;
  }

  /** Thank-you line, audit trail and page numbers on every page. */
  private finish(s: Sheet, shop: Shop, trail: string) {
    const pages = s.doc.getPages();
    pages.forEach((p, i) => {
      s.page = p;
      s.line(L, H - 30, R, H - 30, DEEP, 0.8);
      s.text(trail, L, H - 19, { size: 6.5, color: MUTED });
      s.text(pages.length > 1 ? `Page ${i + 1} of ${pages.length}` : 'Computer generated document', R, H - 19, { size: 6.5, color: MUTED, align: 'right' });
    });
    s.page = pages[pages.length - 1];
    void shop;
  }

  async invoice(shop: Shop, b: any, copyLabel: string): Promise<Buffer> {
    const dup = copyLabel !== 'Original for recipient';
    const nonGst = b.billType === 'non_gst';
    const title = nonGst ? 'SALES BILL (NON-GST)' : 'TAX INVOICE';
    const { doc, s } = await this.start(`${nonGst ? 'Sales Bill' : 'Tax Invoice'} ${b.billNo}`, dup ? 'DUPLICATE' : undefined);
    // A Non-GST bill must not look like a tax invoice: no GSTIN, no tax lines.
    let y = this.header(s, nonGst ? { ...shop, gstin: '' } : shop, title, copyLabel, b.billNo);

    y = this.infoBoxes(s, y,
      { title: 'BILLED TO', rows: [['Name', b.customerName], ['Mobile', b.customerPhone], ['Address', b.customerAddress || '-'], ['PAN', b.customerPan || '-']] },
      { title: nonGst ? 'BILL DETAILS' : 'INVOICE DETAILS', rows: nonGst
        ? [['Bill no.', b.billNo], ['Date', dateTime(b.createdAt)], ['Estimate', b.estNo], ['Bill type', 'Non-GST']]
        : [['Invoice no.', b.billNo], ['Date', dateTime(b.createdAt)], ['Estimate', b.estNo], ['State code', (shop.gstin || '').slice(0, 2) || '-']] });

    // Item table in the familiar jewellery-bill layout (HSN, gross / stone / net weight, rate per gram, VA, making, stone).
    const sum = (k: string) => b.items.reduce((a: number, i: any) => a + Number(i[k] || 0), 0);
    y = s.table(y + 12, [
      { h: 'Sl.', w: 18, a: 'c' }, { h: 'Description', w: 92 }, { h: 'HSN', w: 30, a: 'c' }, { h: 'Purity', w: 38, a: 'c' },
      { h: 'Gr. Wt (g)', w: 40, a: 'r' }, { h: 'St. Wt (g)', w: 36, a: 'r' }, { h: 'Net Wt (g)', w: 40, a: 'r' }, { h: 'Rate / g', w: 48, a: 'r' },
      { h: 'VA', w: 48, a: 'r' }, { h: 'Making', w: 40, a: 'r' }, { h: 'Stone amt', w: 40, a: 'r' }, { h: 'Amount', w: R - L - 470, a: 'r' },
    ], b.items.map((i: any) => [
      String(i.lineNo),
      [i.description, i.tag ? `Tag ${i.tag}` : '', i.huid ? `HUID ${i.huid}` : ''].filter(Boolean).join('\n'),
      HSN_JEWELLERY, i.purityLabel, weight(i.grossWt), weight(i.stoneWt), weight(i.netWt),
      i.boardRate != null && Number(i.boardRate) !== Number(i.rate) ? `${inr(i.rate)} *` : inr(i.rate),
      `${inr(i.vaAmount)}\n${Number(i.vaPct)}%`, inr(i.making), inr(i.stoneAmount), inr(i.amount),
    ]), true, ['', `Total  (${b.items.length} item${b.items.length === 1 ? '' : 's'})`, '', '', weight(sum('grossWt')), weight(sum('stoneWt')), weight(b.netWt), '',
      inr(sum('vaAmount')), inr(sum('making')), inr(sum('stoneAmount')), inr(b.subTotal)]);

    // GST summary by HSN, as on every GST tax invoice.
    if (!nonGst) {
      y += 12;
      const halfPct = Number(b.gstPct) / 2;
      y = s.table(y, [
        { h: 'HSN / SAC', w: 70, a: 'c' }, { h: 'Taxable value', w: 95, a: 'r' }, { h: 'CGST %', w: 52, a: 'c' }, { h: 'CGST amount', w: 85, a: 'r' },
        { h: 'SGST %', w: 52, a: 'c' }, { h: 'SGST amount', w: 85, a: 'r' }, { h: 'Total tax', w: R - L - 439, a: 'r' },
      ], [[HSN_JEWELLERY, inr(b.taxable), `${halfPct}%`, inr(b.cgst), `${halfPct}%`, inr(b.sgst), inr(Number(b.cgst) + Number(b.sgst))]]);
    }
    y += 2;
    const special = b.items.filter((i: any) => i.boardRate != null && Number(i.boardRate) !== Number(i.rate));
    if (special.length) {
      y += 11;
      s.wrap(`* Special rate approved by the owner. Board rate on the day: ${special.map((i: any) => `item ${i.lineNo} Rs. ${inr(i.boardRate)}/g`).join(', ')}.`, R - L, 7.5)
        .forEach((ln, k) => s.text(ln, L + 4, y + k * 9.5, { size: 7.5, color: MUTED }));
    }

    // Summary: words + payments on the left, tax totals on the right.
    if (y > H - 300) y = s.addPage();
    y += 24;
    const half = Number(b.gstPct) / 2;
    const rows: [string, string][] = [['Gross amount', inr(b.subTotal)]];
    if (Number(b.discount) > 0) rows.push(['Discount', `- ${inr(b.discount)}`]);
    if (nonGst) rows.push(['Net amount', inr(b.taxable)], ['Round off', `${Number(b.roundOff) >= 0 ? '+' : ''}${inr(b.roundOff)}`]);
    else rows.push(['Taxable value', inr(b.taxable)], [`CGST @ ${half}%`, inr(b.cgst)], [`SGST @ ${half}%`, inr(b.sgst)], ['Round off', `${Number(b.roundOff) >= 0 ? '+' : ''}${inr(b.roundOff)}`]);
    const ty = s.totals(y, rows, nonGst ? 'BILL TOTAL' : 'GRAND TOTAL', `Rs. ${inr(b.grandTotal)}`);

    const lw = 270;
    s.label('AMOUNT IN WORDS', L, y);
    const wl = s.wrap(rupeesInWords(b.grandTotal), lw - 16, 9, s.f.b);
    s.rect(L, y + 6, lw, wl.length * 12 + 12, SOFT);
    wl.forEach((ln, i) => s.text(ln, L + 8, y + 20 + i * 12, { size: 9, bold: true }));
    let py = y + 6 + wl.length * 12 + 12 + 20;
    const credit = Number(b.creditAmount || 0);
    s.label(credit > 0 ? 'PAYMENT RECEIVED AT BILLING' : 'PAYMENT RECEIVED', L, py);
    py += 8;
    if (!b.payments.length) {
      py += 14;
      s.text('Nothing paid at billing', L + 8, py, { size: 8.5, color: MUTED });
      s.line(L, py + 5, L + lw, py + 5, LINE, 0.4);
    }
    for (const p of b.payments) {
      py += 14;
      s.text(`${p.mode}${p.reference ? `  (Ref: ${p.reference})` : ''}`, L + 8, py, { size: 8.5 });
      s.text(`Rs. ${inr(p.amount)}`, L + lw, py, { size: 8.5, bold: true, align: 'right' });
      s.line(L, py + 5, L + lw, py + 5, LINE, 0.4);
    }
    if (credit > 0) {
      // Credit sale: what is still to be paid and by when, framed so it cannot be missed.
      const paid = b.payments.reduce((a: number, p: any) => a + Number(p.amount), 0);
      py += 14;
      s.text('Total paid at billing', L + 8, py, { size: 8.5, color: MUTED });
      s.text(`Rs. ${inr(paid)}`, L + lw, py, { size: 8.5, bold: true, align: 'right' });
      py += 12;
      s.rect(L, py, lw, 40, SOFT, PRIMARY, 1);
      s.rect(L, py, 3, 40, PRIMARY);
      s.text('BALANCE PENDING', L + 12, py + 15, { size: 8, bold: true, color: PRIMARY, spacing: 0.6 });
      s.text(`Rs. ${inr(credit)}`, L + lw - 8, py + 16, { size: 13, bold: true, color: INK, align: 'right' });
      s.text(`To be paid on or before ${dateOnly(b.dueDate)}${b.creditApprovedBy ? ` · approved by ${b.creditApprovedBy}` : ''}`, L + 12, py + 31, { size: 7.5, color: MUTED });
      py += 40;
    }

    // Terms and signatures sit at the foot of the last page.
    const termLines = s.wrap(shop.terms, R - L - 12, 7.5);
    let fy = Math.max(ty + 26, py + 26);
    const need = 22 + termLines.length * 10 + 80;
    if (fy + need > H - 34) { fy = s.addPage() + 10; }
    fy = Math.max(fy, H - 34 - need);
    s.label('TERMS & CONDITIONS', L, fy);
    termLines.forEach((ln, i) => s.text(ln, L + 6, fy + 13 + i * 10, { size: 7.5, color: MUTED }));
    const sy = H - 52;
    s.line(L, sy - 4, L + 160, sy - 4, MUTED, 0.6);
    if (credit > 0) s.text(`I agree to pay Rs. ${inr(credit)} on or before ${dateOnly(b.dueDate)}.`, L, sy - 12, { size: 7.5, color: INK });
    s.text('Customer signature', L, sy + 8, { size: 8.5, color: MUTED });
    s.text(`For ${shop.shopName.toUpperCase()}`, R, sy - 40, { size: 9, font: s.f.serif, align: 'right', spacing: 0.6 });
    s.line(R - 160, sy - 4, R, sy - 4, MUTED, 0.6);
    s.text('Authorised signatory', R, sy + 8, { size: 8.5, color: MUTED, align: 'right' });
    s.text('Thank you for your purchase. Visit again!', W / 2, sy + 8, { size: 10, font: s.f.italic, color: PRIMARY, align: 'center' });

    this.finish(s, shop, `Priced by ${b.pricedBy} · Approved by ${b.approvedBy} · Cashier ${b.cashier} · Seal ${String(b.seal).slice(0, 12)} · Price locked at billing`);
    return Buffer.from(await doc.save());
  }

  /** Receipt for money paid later against a credit bill. */
  async receipt(shop: Shop, r: any, copyLabel: string): Promise<Buffer> {
    const dup = copyLabel !== 'Original for customer';
    const { doc, s } = await this.start(`Receipt ${r.receiptNo}`, dup ? 'DUPLICATE' : undefined);
    let y = this.header(s, { ...shop, gstin: r.billType === 'non_gst' ? '' : shop.gstin }, 'PAYMENT RECEIPT', copyLabel, r.receiptNo);
    y = this.infoBoxes(s, y,
      { title: 'RECEIVED FROM', rows: [['Name', r.customerName], ['Mobile', r.customerPhone], ['Address', r.customerAddress || '-']] },
      { title: 'RECEIPT DETAILS', rows: [['Receipt no.', r.receiptNo], ['Date', dateTime(r.at)], ['Against bill', r.billNo], ['Bill date', dateOnly(r.billDate)]] });

    y = s.table(y + 14, [{ h: 'Paid by', w: 150 }, { h: 'Reference', w: 200 }, { h: 'Amount', w: R - L - 350, a: 'r' }],
      r.payments.map((p: any) => [p.mode, p.reference || '-', `Rs. ${inr(p.amount)}`]), true, ['Total received', '', `Rs. ${inr(r.amount)}`]);

    y += 26;
    const received = Number(r.balanceBefore) - Number(r.amount);
    const rows: [string, string][] = [
      ['Bill total', `Rs. ${inr(r.grandTotal)}`],
      ['Pending at billing', `Rs. ${inr(r.creditAmount)}`],
      ['Pending before this receipt', `Rs. ${inr(r.balanceBefore)}`],
      ['Received now', `- Rs. ${inr(r.amount)}`],
    ];
    const ty = s.totals(y, rows, Number(r.balanceAfter) > 0 ? 'BALANCE PENDING' : 'FULLY PAID', `Rs. ${inr(r.balanceAfter)}`);
    void received;
    const lw = 270;
    s.label('AMOUNT RECEIVED IN WORDS', L, y);
    const wl = s.wrap(rupeesInWords(r.amount), lw - 16, 9, s.f.b);
    s.rect(L, y + 6, lw, wl.length * 12 + 12, SOFT);
    wl.forEach((ln, i) => s.text(ln, L + 8, y + 20 + i * 12, { size: 9, bold: true }));
    let ny = y + 6 + wl.length * 12 + 30;
    if (Number(r.balanceAfter) > 0) {
      s.text(`Balance of Rs. ${inr(r.balanceAfter)} to be paid on or before ${dateOnly(r.dueDate)}.`, L, ny, { size: 8.5, bold: true, color: INK });
      ny += 14;
    } else {
      s.text('Thank you. The full amount of this bill has been received.', L, ny, { size: 8.5, bold: true, color: INK });
      ny += 14;
    }
    if (r.note) s.wrap(`Note: ${r.note}`, lw, 8).forEach((ln, i) => s.text(ln, L, ny + i * 10, { size: 8, color: MUTED }));

    const sy = Math.max(ty, ny) + 90 > H - 60 ? H - 52 : Math.max(ty, ny) + 90;
    s.line(L, sy - 4, L + 160, sy - 4, MUTED, 0.6);
    s.text('Customer signature', L, sy + 8, { size: 8.5, color: MUTED });
    s.text(`For ${shop.shopName.toUpperCase()}`, R, sy - 40, { size: 9, font: s.f.serif, align: 'right', spacing: 0.6 });
    s.line(R - 160, sy - 4, R, sy - 4, MUTED, 0.6);
    s.text('Received by', R, sy + 8, { size: 8.5, color: MUTED, align: 'right' });
    this.finish(s, shop, `Received by ${r.receivedBy} · Bill ${r.billNo} · Seal ${String(r.seal).slice(0, 12)} · Receipt locked when made`);
    return Buffer.from(await doc.save());
  }

  async voucher(shop: Shop, v: any, copyLabel: string): Promise<Buffer> {
    const dup = copyLabel !== 'Original';
    const { doc, s } = await this.start(`Purchase Voucher ${v.voucherNo}`, dup ? 'DUPLICATE' : undefined);
    let y = this.header(s, shop, 'OLD ACCENT PURCHASE VOUCHER', copyLabel, v.voucherNo);
    let photo: PDFImage | null = null;
    if (v.sellerPhoto) {
      try {
        const bytes = Buffer.from(v.sellerPhoto, 'base64');
        photo = bytes[0] === 0x89 ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      } catch { photo = null; /* unreadable photo: the voucher still prints */ }
    }

    y = this.infoBoxes(s, y,
      { title: 'PURCHASED FROM (SELLER)', rows: [['Name', v.sellerName], ['Mobile', v.sellerPhone], [v.idType, v.idNumber], ['Address', v.sellerAddress || '-']], photo },
      { title: 'VOUCHER DETAILS', rows: [['Voucher no.', v.voucherNo], ['Date', dateTime(v.createdAt)], ['Paid by', v.payMode], ['Reference', v.reference || '-'], ...(v.quoteNo ? [['Quote', v.quoteNo] as [string, unknown]] : [])] });

    y = s.table(y + 14, [
      { h: '#', w: 18, a: 'c' }, { h: 'Description', w: 118 }, { h: 'Purity', w: 56 }, { h: 'Gross g', w: 50, a: 'r' }, { h: 'Less g', w: 46, a: 'r' },
      { h: 'Net g', w: 50, a: 'r' }, { h: 'Touch %', w: 48, a: 'r' }, { h: 'Fine g', w: 52, a: 'r' }, { h: 'Value', w: R - L - 438, a: 'r' },
    ], v.items.map((i: any) => [String(i.lineNo), i.description, i.purityLabel, weight(i.grossWt), weight(i.lessWt), weight(i.netWt), Number(i.touchPct).toFixed(2), weight(i.fineWt), inr(i.value)]));

    const rates = [...new Set(v.items.map((i: any) => `${i.metal} Rs. ${inr(i.rate)} per g fine`))].join('   ·   ');
    s.text(`Rate applied: ${rates}`, L + 4, y + 12, { size: 7.5, color: MUTED });

    if (y > H - 390) y = s.addPage();
    y += 34;
    const ty = s.totals(y, [['Gross value', inr(v.grossValue)], ['Less: testing / melting', `- ${inr(v.lessCharges)}`]], 'PAID TO SELLER', `Rs. ${inr(v.payable)}`);
    const lw = 270;
    s.label('AMOUNT IN WORDS', L, y);
    const wl = s.wrap(rupeesInWords(v.payable), lw - 16, 9, s.f.b);
    s.rect(L, y + 6, lw, wl.length * 12 + 12, SOFT);
    wl.forEach((ln, i) => s.text(ln, L + 8, y + 20 + i * 12, { size: 9, bold: true }));

    y = Math.max(ty, y + wl.length * 12 + 18) + 22;
    s.label("SELLER'S DECLARATION", L, y);
    const dl = s.wrap(v.declaration, R - L - 20, 9);
    s.rect(L, y + 6, R - L, dl.length * 12.5 + 14, undefined, LINE);
    dl.forEach((ln, i) => s.text(ln, L + 10, y + 21 + i * 12.5, { size: 9 }));
    y += 6 + dl.length * 12.5 + 14 + 16;

    if (y > H - 160) { y = s.addPage(); }
    const sy = Math.max(y, H - 150);
    s.rect(L, sy, 200, 100, undefined, LINE);
    s.rect(L + 210, sy, 100, 100, undefined, LINE);
    s.rect(L + 320, sy, R - L - 320, 100, undefined, LINE);
    if (v.signature) {
      try {
        const bytes = Buffer.from(v.signature, 'base64');
        const img = bytes[0] === 0x89 ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
        const dims = img.scaleToFit(188, 62);
        s.page.drawImage(img, { x: L + 6, y: H - sy - 8 - dims.height, width: dims.width, height: dims.height });
      } catch { /* signature image unreadable – the wet signature line is still printed */ }
    }
    s.line(L + 8, sy + 78, L + 192, sy + 78, MUTED);
    s.text('Seller signature (signed on screen)', L + 8, sy + 91, { size: 8, color: MUTED });
    s.text('Left thumb impression', L + 260, sy + 91, { size: 8, color: MUTED, align: 'center' });
    s.text(`For ${shop.shopName.toUpperCase()}`, L + 328, sy + 16, { size: 8.5, font: s.f.serif, spacing: 0.5 });
    s.line(L + 328, sy + 78, R - 8, sy + 78, MUTED);
    s.text(`Authorised signatory · ${v.cashier}`, L + 328, sy + 91, { size: 8, color: MUTED });

    const people = v.pricedBy ? `Priced by ${v.pricedBy} · Approved by ${v.approvedBy} · Paid by ${v.cashier} · ` : '';
    this.finish(s, shop, `${people}Seal ${String(v.seal).slice(0, 12)} · Original ID verified · Amounts locked at the time of purchase`);
    return Buffer.from(await doc.save());
  }

  async daybook(shop: Shop, d: any): Promise<Buffer> {
    const { doc, s } = await this.start(`Day book ${d.date}`);
    let y = this.header(s, shop, 'DAY BOOK', dateOnly(d.date), dateOnly(d.date));
    const g = (v: number) => `${weight(v)} g`;

    // Cash drawer (left) and metal in grams (right), side by side.
    s.label('CASH DRAWER', L, y + 6);
    const cy = y + 14;
    const lines: [string, number][] = [['Opening cash', d.opening], ['Cash from sales', d.cashSales], ['Cash from dues received', d.cashDues || 0], ['Other cash in', d.cashOtherIn],
      ['Cash paid for old gold', -d.cashOldGold], ['Other cash out', -d.cashOtherOut]];
    s.rect(L, cy, 255, lines.length * 16 + 12, undefined, LINE);
    lines.forEach(([k, v], i) => {
      s.text(k, L + 10, cy + 16 + i * 16, { size: 9, color: MUTED });
      s.text(`${v < 0 ? '- ' : ''}Rs. ${inr(Math.abs(v))}`, L + 245, cy + 16 + i * 16, { size: 9, align: 'right' });
    });
    const by = cy + lines.length * 16 + 12;
    s.rect(L, by, 255, 26, PRIMARY);
    s.text('CASH EXPECTED IN DRAWER', L + 10, by + 17, { size: 8, bold: true, color: ACCENT, spacing: 0.4 });
    s.text(`Rs. ${inr(d.drawer)}`, L + 245, by + 17, { size: 10.5, bold: true, color: ACCENT, align: 'right' });

    const mx = L + 268, mw = R - mx;
    s.label('GOLD & SILVER IN GRAMS', mx, y + 6);
    const m = d.metal;
    const mrows: [string, number, number, boolean?][] = [
      ['Opening in hand', m.opening.gold, m.opening.silver],
      ['+ Old gold / silver bought (net)', m.bought.gold, m.bought.silver],
      ['+ Other metal received', m.otherIn.gold, m.otherIn.silver],
      ['- Jewellery sold (net)', -m.sold.gold, -m.sold.silver],
      ['- Other metal given out', -m.otherOut.gold, -m.otherOut.silver],
    ];
    s.rect(mx, cy, mw, 18, SOFT);
    s.text('Gold', mx + mw - 80, cy + 12, { size: 7.5, bold: true, align: 'right', color: MUTED });
    s.text('Silver', mx + mw - 8, cy + 12, { size: 7.5, bold: true, align: 'right', color: MUTED });
    mrows.forEach(([k, gv, sv], i) => {
      const yy = cy + 32 + i * 16;
      s.text(k, mx + 8, yy, { size: 8.5, color: MUTED });
      s.text(g(gv), mx + mw - 80, yy, { size: 8.5, align: 'right' });
      s.text(g(sv), mx + mw - 8, yy, { size: 8.5, align: 'right' });
    });
    s.rect(mx, cy, mw, mrows.length * 16 + 26, undefined, LINE);
    const my = cy + mrows.length * 16 + 26;
    s.rect(mx, my, mw, 26, PRIMARY);
    s.text('CLOSING IN HAND', mx + 8, my + 17, { size: 8, bold: true, color: ACCENT, spacing: 0.4 });
    s.text(g(m.closing.gold), mx + mw - 80, my + 17, { size: 9.5, bold: true, color: ACCENT, align: 'right' });
    s.text(g(m.closing.silver), mx + mw - 8, my + 17, { size: 9.5, bold: true, color: ACCENT, align: 'right' });
    if (m.bought.fineGold) s.text(`Old gold fine weight bought: ${g(m.bought.fineGold)}`, mx + 4, my + 38, { size: 7.5, color: MUTED });
    y = Math.max(by, my) + 50;

    s.label('BY PAYMENT MODE', L, y);
    y = s.table(y + 8, [{ h: 'Mode', w: 163 }, { h: 'Received', w: 120, a: 'r' }, { h: 'Paid out', w: 120, a: 'r' }, { h: 'Net', w: R - L - 403, a: 'r' }],
      d.modes.map((mm: any) => [mm.mode, inr(mm.received), inr(mm.paid), inr(mm.received - mm.paid)]));
    y += 22;
    if (d.entries.length) {
      if (y > H - 160) y = s.addPage();
      s.label('ENTRIES', L, y);
      s.table(y + 8, [{ h: 'Time', w: 44 }, { h: 'Number / type', w: 104 }, { h: 'Name / details', w: 159 }, { h: 'Gold g', w: 58, a: 'r' }, { h: 'Silver g', w: 58, a: 'r' }, { h: 'Amount', w: R - L - 423, a: 'r' }],
        d.entries.map((e: any) => {
          const sign = e.dir === 'out' ? '- ' : '+ ';
          const type = e.kind === 'sale' ? 'Sale' : e.kind === 'oldgold' ? 'Old gold bought' : e.kind === 'due' ? 'Dues received' : e.category;
          const name = e.cancelled ? `${e.name}\nCANCELLED: ${e.cancelReason}`
            : e.kind === 'sale' && Number(e.credit) > 0 ? `${e.name}\nBill Rs. ${inr(e.billTotal)} · Rs. ${inr(e.credit)} pending till ${dateOnly(e.dueDate)}`
            : e.kind === 'due' ? `${e.name}\nBill ${e.billNo} · ${e.mode || ''} · balance Rs. ${inr(e.balanceAfter)}`
            : e.mode && e.kind === 'manual' ? `${e.name}\n${e.mode}${e.reference ? ` · ${e.reference}` : ''}` : e.name;
          return [dateTime(e.at).slice(11), `${e.no}\n${type}`, name,
            e.goldG ? `${e.cancelled ? '' : e.metalDir === 'out' ? '- ' : '+ '}${weight(e.goldG)}` : '',
            e.silverG ? `${e.cancelled ? '' : e.metalDir === 'out' ? '- ' : '+ '}${weight(e.silverG)}` : '',
            e.amount ? `${e.cancelled ? '' : sign}${inr(e.amount)}` : ''];
        }));
    }
    s.page = doc.getPages()[doc.getPageCount() - 1];
    s.line(L, H - 56, L + 160, H - 56, MUTED);
    s.line(R - 160, H - 56, R, H - 56, MUTED);
    s.text('Cashier', L, H - 44, { size: 8.5, color: MUTED });
    s.text('Checked by', R, H - 44, { size: 8.5, color: MUTED, align: 'right' });
    this.finish(s, shop, `Day book for ${dateOnly(d.date)} · printed ${dateTime(new Date())}`);
    return Buffer.from(await doc.save());
  }

  /** Summary band of small figures, used at the top of registers and the backup report. */
  private stats(s: Sheet, y: number, items: [string, string][]): number {
    const n = items.length, gap = 8, w = (R - L - gap * (n - 1)) / n;
    items.forEach(([k, v], i) => {
      const x = L + i * (w + gap);
      s.rect(x, y, w, 40, i === 0 ? PRIMARY : SOFT, i === 0 ? undefined : LINE);
      s.text(k.toUpperCase(), x + 8, y + 14, { size: 6.5, bold: true, color: i === 0 ? ON_PRIMARY : MUTED, spacing: 0.3 });
      s.text(v, x + 8, y + 31, { size: 11, bold: true, color: i === 0 ? WHITE : INK });
    });
    return y + 40;
  }

  /** Sales register or old gold purchase register for any date range. */
  async register(shop: Shop, kind: 'sales' | 'purchases', from: string, to: string, data: { rows: any[]; totals: any }): Promise<Buffer> {
    const sales = kind === 'sales';
    const title = sales ? 'SALES REGISTER' : 'OLD GOLD PURCHASE REGISTER';
    const period = `${dateOnly(from)} to ${dateOnly(to)}`;
    const { doc, s } = await this.start(`${sales ? 'Sales' : 'Purchase'} register ${from} to ${to}`);
    let y = this.header(s, shop, title, period, period);
    const t = data.totals;
    if (sales) {
      y = this.stats(s, y + 4, [['Total sales', `Rs. ${inr(t.total)}`], ['Bills: GST / Non-GST', `${t.gstBills} / ${t.nonGstBills}`],
        ['Gold sold', `${weight(t.goldWt)} g`], ['Silver sold', `${weight(t.silverWt)} g`], ['GST collected', `Rs. ${inr(t.gst)}`]]);
      y = s.table(y + 14, [
        { h: 'Date', w: 52 }, { h: 'Bill no.', w: 82 }, { h: 'Customer', w: 102 }, { h: 'Gold g', w: 50, a: 'r' }, { h: 'Silver g', w: 50, a: 'r' },
        { h: 'Taxable', w: 64, a: 'r' }, { h: 'GST', w: 52, a: 'r' }, { h: 'Total', w: R - L - 452, a: 'r' },
      ], data.rows.map((b: any) => [
        dateOnly(b.billDate), `${b.billNo}\n${b.billType === 'non_gst' ? 'Non-GST' : 'GST'} · ${b.paidBy || ''}`, `${b.customerName}\n${b.customerPhone}`,
        b.goldWt ? weight(b.goldWt) : '-', b.silverWt ? weight(b.silverWt) : '-', inr(b.taxable), inr(Number(b.cgst) + Number(b.sgst)), inr(b.grandTotal),
      ]));
      y += 6;
      s.rect(L, y, R - L, 22, SOFT);
      s.text('TOTAL', L + 8, y + 15, { size: 8, bold: true });
      s.text(`Gold ${weight(t.goldWt)} g · Silver ${weight(t.silverWt)} g · Taxable Rs. ${inr(t.taxable)} · GST Rs. ${inr(t.gst)} · Total Rs. ${inr(t.total)}`, R - 8, y + 15, { size: 8, bold: true, align: 'right' });
    } else {
      y = this.stats(s, y + 4, [['Total paid', `Rs. ${inr(t.paid)}`], ['Vouchers', String(t.vouchers)], ['Gold net / fine', `${weight(t.goldNet)} / ${weight(t.goldFine)} g`],
        ['Silver net / fine', `${weight(t.silverNet)} / ${weight(t.silverFine)} g`]]);
      y = s.table(y + 14, [
        { h: 'Date', w: 52 }, { h: 'Voucher no.', w: 84 }, { h: 'Seller', w: 112 }, { h: 'Metal', w: 40 }, { h: 'Net g', w: 54, a: 'r' },
        { h: 'Fine g', w: 54, a: 'r' }, { h: 'Mode', w: 58 }, { h: 'Paid', w: R - L - 454, a: 'r' },
      ], data.rows.map((v: any) => [
        dateOnly(v.voucherDate), v.voucherNo, `${v.sellerName}\n${v.sellerPhone} · ${v.idType} ${v.idNumber}`, v.metals || '-',
        weight(v.netWt), weight(v.fineWt), v.payMode, inr(v.payable),
      ]));
      y += 6;
      s.rect(L, y, R - L, 22, SOFT);
      s.text('TOTAL', L + 8, y + 15, { size: 8, bold: true });
      s.text(`Gold ${weight(t.goldNet)} g net (${weight(t.goldFine)} g fine) · Silver ${weight(t.silverNet)} g net · Paid Rs. ${inr(t.paid)}`, R - 8, y + 15, { size: 8, bold: true, align: 'right' });
    }
    if (!data.rows.length) s.text('No records in this period.', L + 4, y + 40, { size: 9, color: MUTED });
    this.finish(s, shop, `${title.toLowerCase().replace(/^./, (c) => c.toUpperCase())} · ${period} · printed ${dateTime(new Date())}`);
    return Buffer.from(await doc.save());
  }

  /** Full data backup as one PDF: one section per table, readable columns only (Excel has every column). */
  async backup(shop: Shop, summary: [string, string][], sections: { title: string; cols: { h: string; w: number; a?: 'r' | 'c' }[]; rows: string[][]; note?: string }[]): Promise<Buffer> {
    const { doc, s } = await this.start(`Kanaga Jewellers full data backup ${dateTime(new Date())}`);
    let y = this.header(s, shop, 'FULL DATA BACKUP', dateTime(new Date()), 'Backup');
    s.label('CONTENTS', L, y + 6);
    y += 14;
    summary.forEach(([k, v], i) => {
      const col = i % 2, row = Math.floor(i / 2), x = L + col * ((R - L) / 2);
      s.text(k, x + 6, y + 12 + row * 14, { size: 8.5, color: MUTED });
      s.text(v, x + (R - L) / 2 - 12, y + 12 + row * 14, { size: 8.5, bold: true, align: 'right' });
    });
    y += Math.ceil(summary.length / 2) * 14 + 24;
    for (const sec of sections) {
      if (y > H - 170) y = s.addPage();
      s.label(`${sec.title.toUpperCase()} (${sec.rows.length})`, L, y);
      if (sec.note) s.text(sec.note, R, y, { size: 7, color: MUTED, align: 'right' });
      if (!sec.rows.length) { s.text('No records', L + 6, y + 16, { size: 8, color: MUTED }); y += 36; continue; }
      y = s.table(y + 8, sec.cols, sec.rows, false) + 26;
    }
    this.finish(s, shop, `Full data backup · ${shop.shopName} · created ${dateTime(new Date())} · photos and signatures are kept in the database backup`);
    return Buffer.from(await doc.save());
  }

  /**
   * Jewellery tags: Code 128 barcode of the tag number plus the piece's details, in plain black for thermal tag
   * printers. VA and making are printed only when asked (customers see the tag). The heading is the shop name with the
   * supplier's tag code (KANAGA-A1).
   */
  async tags(shop: Shop, items: any[], size: TagSize, showCharges = false, showSupplier = true): Promise<Buffer> {
    const doc = await PDFDocument.create();
    doc.setTitle(`Tags (${items.length})`); doc.setCreator('Kanaga Jewellers Billing'); doc.setProducer('Kanaga Jewellers Billing');
    const fr = await doc.embedFont(StandardFonts.Helvetica), fb = await doc.embedFont(StandardFonts.HelveticaBold);
    const K = rgb(0, 0, 0);
    const shortName = clean(shop.shopName).toUpperCase().split(/\s+/).filter(Boolean)[0] || 'SHOP';
    const heading = (p: any) => (showSupplier && p.supplierCode ? `${shortName}-${p.supplierCode}` : shortName);
    const w3 = (v: unknown) => Number(v || 0).toFixed(3);
    const put = (page: PDFPage, t: string, x: number, y: number, sz: number, bold = false, align: 'l' | 'c' | 'r' = 'l', maxW = 0) => {
      const f = bold ? fb : fr;
      let str = clean(t).replace(/\s+/g, ' ').trim();
      if (maxW) while (str.length > 1 && f.widthOfTextAtSize(str, sz) > maxW) str = str.slice(0, -1);
      const w = f.widthOfTextAtSize(str, sz);
      page.drawText(str, { x: align === 'c' ? x - w / 2 : align === 'r' ? x - w : x, y, size: sz, font: f, color: K });
    };
    const bars = (page: PDFPage, text: string, x: number, y: number, w: number, h: number) => {
      const { bars: list, modules } = code128Bars(text);
      const m = w / (modules + 20);               // 10-module quiet zone on each side
      for (const [st, bw] of list) page.drawRectangle({ x: x + (10 + st) * m, y, width: bw * m, height: h, color: K });
    };
    const head = (p: any) => `${p.categoryName || p.name} ${p.purity}`;
    const name = (p: any) => (p.name && p.name !== p.categoryName ? p.name : p.categoryName || p.name || '');
    const stone = (p: any) => (Number(p.stoneWt) > 0 || p.stoneType
      ? `St ${p.stoneType || 'stone'}${Number(p.stonePcs) ? ` ${p.stonePcs}pc` : ''} ${w3(p.stoneWt)}` : '');
    const extra = (p: any) => [p.size ? `Sz ${p.size}` : '', p.huid ? `HUID ${p.huid}` : '',
      showCharges ? `VA ${Number(p.vaPct)}%` : '', showCharges && Number(p.making) ? `MC ${Number(p.making)}${p.makingMode === 'per_g' ? '/g' : ''}` : ''].filter(Boolean).join('  ');

    // 95 × 12 mm dumbbell tag: barcode + tag no. on the left head, details on the right head, the neck left blank.
    const dumbbell = (p: any) => {
      const page = doc.addPage([95 * MM, 12 * MM]);
      put(page, heading(p), 16 * MM, 10.15 * MM, 4.2, true, 'c', 28 * MM);
      bars(page, p.tag, 1.5 * MM, 3.35 * MM, 29 * MM, 5.6 * MM);
      put(page, p.tag, 16 * MM, 1.05 * MM, 5.6, true, 'c', 28 * MM);
      const x = 64.5 * MM, mw = 29 * MM;
      const rows = [head(p), `G ${w3(p.grossWt)}  N ${w3(p.netWt)}`, stone(p) || (p.name !== p.categoryName ? name(p) : ''), extra(p)].filter(Boolean);
      rows.slice(0, 4).forEach((t, i) => put(page, t, x, (9.6 - i * 2.6) * MM, i === 0 ? 5.4 : 5, i <= 1, 'l', mw));
    };

    // Rectangular label of any size (50×25 mm roll, or one cell of the A4 sheet).
    const label = (page: PDFPage, x: number, y: number, w: number, h: number, p: any) => {
      const s = Math.min(1.3, h / (25 * MM)), pad = 2 * MM * s, top = y + h;
      put(page, heading(p), x + pad, top - pad - 6 * s, 6 * s, true, 'l', w / 2);
      put(page, p.purity, x + w - pad, top - pad - 7 * s, 7 * s, true, 'r');
      const row2 = top - pad - 6 * s - 7.5 * s;
      put(page, name(p), x + pad, row2, 6 * s, false, 'l', w - 2 * pad - (p.size ? 20 * s : 0));
      if (p.size) put(page, `Sz ${p.size}`, x + w - pad, row2, 6 * s, false, 'r');
      const b2 = y + pad, b1 = b2 + 7.2 * s, tagY = b1 + 8.2 * s, barY = tagY + 9 * s, barTop = row2 - 2.5 * s;
      bars(page, p.tag, x + pad, barY, w - 2 * pad, Math.max(8, barTop - barY));
      put(page, p.tag, x + w / 2, tagY, 8 * s, true, 'c');
      put(page, `G ${w3(p.grossWt)} g   N ${w3(p.netWt)} g`, x + pad, b1, 6.5 * s, true, 'l', w - 2 * pad);
      put(page, [stone(p), extra(p).replace(/Sz \S+\s*/, '')].filter(Boolean).join('  '), x + pad, b2, 5.5 * s, false, 'l', w - 2 * pad);
    };

    if (size === 'tag') items.forEach(dumbbell);
    else if (size === 'label') items.forEach((p) => label(doc.addPage([50 * MM, 25 * MM]), 0, 0, 50 * MM, 25 * MM, p));
    else {
      // A4, 3 × 7 labels of 63.5 × 38.1 mm (Avery L7160 / J8160 and equivalents).
      const lw = 63.5 * MM, lh = 38.1 * MM, left = 7.25 * MM, topM = 15.15 * MM, pitch = 66.04 * MM;
      let page: PDFPage | null = null;
      items.forEach((p, i) => {
        const k = i % 21;
        if (k === 0) page = doc.addPage([W, H]);
        const col = k % 3, row = Math.floor(k / 3);
        label(page!, left + col * pitch, H - topM - (row + 1) * lh, lw, lh, p);
      });
    }
    return Buffer.from(await doc.save());
  }

  /** Jewellery tags drawn for the tag printer, one tag per page at the exact tag size (print at 100 %). */
  async bitmapTags(pngs: Buffer[], widthMm: number, heightMm: number): Promise<Buffer> {
    const doc = await PDFDocument.create();
    doc.setTitle(`Tags (${pngs.length})`); doc.setCreator('Kanaga Jewellers Billing'); doc.setProducer('Kanaga Jewellers Billing');
    const pw = widthMm * MM, ph = heightMm * MM;
    for (const png of pngs) {
      const img = await doc.embedPng(png);
      doc.addPage([pw, ph]).drawImage(img, { x: 0, y: 0, width: pw, height: ph });
    }
    return Buffer.from(await doc.save());
  }

  /**
   * Price slip for a scanned piece – 80 mm wide, for a receipt printer or any printer.
   * Shows the piece and its price at today's board rate. Not a bill: the cashier bills it.
   */
  async priceSlip(shop: Shop, p: any, pr: any, printedBy: string, when: Date): Promise<Buffer> {
    const doc = await PDFDocument.create();
    doc.setTitle(`Price ${p.tag}`); doc.setCreator('Kanaga Jewellers Billing'); doc.setProducer('Kanaga Jewellers Billing');
    const fr = await doc.embedFont(StandardFonts.Helvetica), fb = await doc.embedFont(StandardFonts.HelveticaBold), fs = await doc.embedFont(StandardFonts.TimesRomanBold);
    const K = rgb(0, 0, 0), G = rgb(0.35, 0.35, 0.35);
    const PW = 80 * MM, M = 4 * MM, CW = PW - 2 * M;
    const w3 = (v: unknown) => Number(v || 0).toFixed(3);
    const net = Number(p.netWt);
    const making = p.makingMode === 'per_g' ? `Making (Rs. ${inr(Number(p.making))}/g x ${w3(net)} g)` : 'Making';
    const lines: Array<{ kind: 'text' | 'pair' | 'rule' | 'bars' | 'gap'; t?: string; v?: string; size?: number; bold?: boolean; serif?: boolean; center?: boolean; grey?: boolean; h?: number }> = [];
    const T = (t: string, o: Partial<(typeof lines)[number]> = {}) => lines.push({ kind: 'text', t, size: 8, ...o });
    const P = (t: string, v: string, o: Partial<(typeof lines)[number]> = {}) => lines.push({ kind: 'pair', t, v, size: 8, ...o });
    T(clean(shop.shopName).toUpperCase(), { size: 12, serif: true, center: true });
    if (shop.address) T(shop.address, { size: 6.5, center: true, grey: true });
    if (shop.phone) T(`Ph: ${shop.phone}`, { size: 6.5, center: true, grey: true });
    lines.push({ kind: 'rule' });
    T('PRICE DETAILS', { size: 8, bold: true, center: true });
    T(`${dateTime(when)}  ·  Not a bill`, { size: 6.5, center: true, grey: true });
    lines.push({ kind: 'bars', t: p.tag, h: 9 * MM });
    T(p.tag, { size: 10, bold: true, center: true });
    lines.push({ kind: 'gap', h: 3 });
    T(p.name && p.categoryName && p.name !== p.categoryName ? `${p.name} (${p.categoryName})` : (p.name || p.categoryName || ''), { size: 9, bold: true });
    P('Purity', p.purityLabel || p.purity);
    P('Gross weight', `${w3(p.grossWt)} g`);
    if (Number(p.stoneWt) > 0) P('Stone weight', `${w3(p.stoneWt)} g`);
    P('Net weight', `${w3(p.netWt)} g`, { bold: true });
    if (p.stoneType || Number(p.stonePcs) > 0) P('Stone', [p.stoneType, Number(p.stonePcs) ? `${p.stonePcs} pcs` : ''].filter(Boolean).join(' · '));
    if (p.size) P('Size', String(p.size));
    if (p.huid) P('HUID', p.huid);
    lines.push({ kind: 'rule' });
    if (pr) {
      P(`Rate today (${p.purity})`, `Rs. ${inr(pr.rate)}/g`);
      P('Metal value', `Rs. ${inr(pr.metal)}`);
      P(`VA ${Number(p.vaPct)}%`, `Rs. ${inr(pr.va)}`);
      P(making, `Rs. ${inr(pr.making)}`);
      if (Number(pr.stone) > 0) P('Stone value', `Rs. ${inr(pr.stone)}`);
      P('Amount before GST', `Rs. ${inr(pr.amount)}`, { bold: true });
      P(`GST ${Number(pr.gstPct)}%`, `Rs. ${inr(pr.gst)}`);
      lines.push({ kind: 'rule' });
      P('With GST bill', `Rs. ${inr(pr.total, 0)}`, { size: 11, bold: true });
      P('Non-GST bill', `Rs. ${inr(pr.nonGstTotal, 0)}`, { size: 9, bold: true });
      lines.push({ kind: 'gap', h: 3 });
      T('Price at today\'s board rate, before any discount. The final bill is made by the cashier.', { size: 6.5, grey: true });
    } else {
      T('Today\'s rates are not set, so no price is shown.', { size: 8, bold: true });
    }
    T(`Printed by ${printedBy}`, { size: 6.5, grey: true });

    // measure, then draw
    const wrapTo = (t: string, f: PDFFont, size: number, width: number) => {
      const words = clean(t).split(/\s+/).filter(Boolean), out: string[] = [];
      let cur = '';
      for (const w of words) { const nx = cur ? `${cur} ${w}` : w; if (f.widthOfTextAtSize(nx, size) <= width || !cur) cur = nx; else { out.push(cur); cur = w; } }
      if (cur) out.push(cur);
      return out.length ? out : [''];
    };
    const heightOf = (l: (typeof lines)[number]) => {
      if (l.kind === 'rule') return 7;
      if (l.kind === 'gap') return l.h || 3;
      if (l.kind === 'bars') return (l.h || 0) + 3;
      const f = l.serif ? fs : l.bold ? fb : fr, size = l.size || 8;
      return (l.kind === 'text' ? wrapTo(l.t || '', f, size, CW).length : 1) * size * 1.3;
    };
    const total = M + lines.reduce((a, l) => a + heightOf(l), 0) + M;
    const page = doc.addPage([PW, total]);
    let y = total - M;
    for (const l of lines) {
      const h = heightOf(l);
      if (l.kind === 'rule') { page.drawLine({ start: { x: M, y: y - 3.5 }, end: { x: PW - M, y: y - 3.5 }, thickness: 0.6, color: K, dashArray: [2, 1.5] }); }
      else if (l.kind === 'bars') {
        const { bars: list, modules } = code128Bars(l.t!);
        const m = Math.min(1.2, (CW * 0.9) / (modules + 20)), bw = modules * m, x0 = (PW - bw) / 2;
        for (const [st, wd] of list) page.drawRectangle({ x: x0 + st * m, y: y - (l.h || 0), width: wd * m, height: l.h || 0, color: K });
      } else if (l.kind === 'text') {
        const f = l.serif ? fs : l.bold ? fb : fr, size = l.size || 8;
        wrapTo(l.t || '', f, size, CW).forEach((t, i) => {
          const w = f.widthOfTextAtSize(t, size);
          page.drawText(t, { x: l.center ? (PW - w) / 2 : M, y: y - size - i * size * 1.3 + 1, size, font: f, color: l.grey ? G : K });
        });
      } else if (l.kind === 'pair') {
        const f = l.bold ? fb : fr, size = l.size || 8, v = clean(l.v || '');
        const vw = f.widthOfTextAtSize(v, size);
        let t = clean(l.t || '');
        while (t.length > 1 && f.widthOfTextAtSize(t, size) > CW - vw - 6) t = t.slice(0, -1);
        page.drawText(t, { x: M, y: y - size + 1, size, font: f, color: K });
        page.drawText(v, { x: PW - M - vw, y: y - size + 1, size, font: f, color: K });
      }
      y -= h;
    }
    return Buffer.from(await doc.save());
  }
}
