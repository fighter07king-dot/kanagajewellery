import { BadRequestException, Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query, Res } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, Roles } from '../common/decorators';
import { AuthUser } from '../common/security';
import { ZodPipe, zMoney, zWeight } from '../common/zod.pipe';
import { sendPdf } from './documents.controller';
import { InventoryService } from './inventory.service';

const purity = z.enum(['24K', '22K', '18K', 'S999', 'S925'], { errorMap: () => ({ message: 'Choose the purity' }) });
const optId = z.coerce.number().int().positive().optional().nullable();
const Piece = z.object({
  category: z.string().trim().toUpperCase().regex(/^[A-Z]{2,3}$/, 'Choose the category'),
  typeId: optId,
  name: z.string().trim().max(80).optional().default(''),
  purity,
  grossWt: zWeight.refine((v) => v > 0, 'Gross weight must be more than zero'),
  stoneWt: zWeight.default(0),
  vaPct: z.coerce.number().min(0, 'VA % must be 0 to 100').max(100, 'VA % must be 0 to 100').default(0),
  making: zMoney.default(0),
  makingMode: z.enum(['fixed', 'per_g']).default('fixed'),
  stoneType: z.string().trim().max(60).optional().default(''),
  stonePcs: z.coerce.number().int().min(0).max(9999).default(0),
  stoneAmount: zMoney.default(0),
  huid: z.string().trim().toUpperCase().refine((v) => v === '' || /^[A-Z0-9]{6}$/.test(v), 'HUID must be 6 letters/numbers').optional().default(''),
  rfid: z.string().trim().max(80).optional().default(''),
  size: z.string().trim().max(20).optional().default(''),
  note: z.string().trim().max(200).optional().default(''),
});
const InwardDto = z.object({
  supplierId: z.coerce.number().int().positive().optional().nullable(),
  supplier: z.string().trim().max(80).optional().default(''),
  supplierRef: z.string().trim().max(40).optional().default(''),
  note: z.string().trim().max(200).optional().default(''),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  items: z.array(Piece).min(1, 'Add at least one piece').max(200, 'At most 200 pieces in one entry'),
}).refine((d) => !!d.supplierId || d.supplier.length > 0, { message: 'Choose who brought the stock (supplier / karigar)', path: ['supplier'] });
// Single piece: the category may be left out only when a tag number is typed in (older stock).
const ProductDto = Piece.extend({
  tag: z.string().trim().max(30).optional().default(''),
  category: z.string().trim().toUpperCase().refine((v) => v === '' || /^[A-Z]{2,3}$/.test(v), 'Choose the category').optional().default(''),
  supplierId: z.coerce.number().int().positive().optional().nullable(),
  supplier: z.string().trim().max(80).optional().default(''),
});
const RfidDto = z.object({ rfid: z.string().trim().max(80) });
const WithdrawDto = z.object({ reason: z.string().trim().min(3, 'Enter the reason for withdrawing the piece').max(200) });
const SupplierDto = z.object({
  name: z.string().trim().min(1, 'Enter the supplier name').max(80),
  code: z.string().trim().toUpperCase().refine((v) => v === '' || /^[A-Z][0-9]{0,3}$/.test(v), 'Tag code: one letter, then up to 3 numbers (A, A1, A12)').optional().default(''),
  phone: z.string().trim().refine((v) => v === '' || /^[0-9]{6,12}$/.test(v), 'Phone: 6 to 12 digits').optional().default(''),
  gstin: z.string().trim().toUpperCase().refine((v) => v === '' || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v), 'GSTIN looks wrong').optional().default(''),
  city: z.string().trim().max(60).optional().default(''),
  note: z.string().trim().max(200).optional().default(''),
  active: z.boolean().optional().default(true),
});
const CategoryDto = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z]{2,3}$/, 'Code: 2 or 3 letters (it starts the tag numbers, e.g. RG00001)'),
  name: z.string().trim().min(1, 'Enter the category name').max(40),
  active: z.boolean().optional().default(true),
  sort: z.coerce.number().int().min(0).max(9999).optional().nullable(),
});
const TypeDto = z.object({
  category: z.string().trim().toUpperCase().regex(/^[A-Z]{2,3}$/, 'Choose the category'),
  name: z.string().trim().min(1, 'Enter the type name').max(60),
  active: z.boolean().optional().default(true),
  sort: z.coerce.number().int().min(0).max(9999).optional().nullable(),
});
const PrintDto = z.object({ ids: z.array(z.coerce.number().int().positive()).min(1, 'Choose the tags to print').max(500), charges: z.boolean().optional() });
const TagSettingsBody = z.object({ settings: z.record(z.any()).optional(), productId: z.coerce.number().int().positive().optional(), test: z.boolean().optional() });
const idList = (ids: string) => String(ids || '').split(',').map((x) => parseInt(x, 10)).filter((x) => Number.isInteger(x) && x > 0);
const chargesOf = (v?: string) => (v === '1' ? true : v === '0' ? false : undefined);

/** Inventory manager: stock coming in, tagged pieces, RFID, tags. Pricing and cashier scan and look up. */
@Controller()
export class InventoryController {
  constructor(private readonly s: InventoryService) {}

  @Roles('admin', 'pricing', 'cashier', 'inventory') @Get('product-categories')
  categories(@Query('all') all?: string) { return this.s.categories(all === '1'); }

  // Categories and types: inventory and owner
  @Roles('admin', 'inventory') @Post('product-categories')
  addCategory(@CurrentUser() u: AuthUser, @Body(new ZodPipe(CategoryDto)) d: z.infer<typeof CategoryDto>) { return this.s.saveCategory(u, null, d); }

  @Roles('admin', 'inventory') @Put('product-categories/:code')
  editCategory(@CurrentUser() u: AuthUser, @Param('code') code: string, @Body(new ZodPipe(CategoryDto)) d: z.infer<typeof CategoryDto>) {
    return this.s.saveCategory(u, String(code || '').trim().toUpperCase(), d);
  }

  @Roles('admin', 'inventory') @Post('product-types')
  addType(@CurrentUser() u: AuthUser, @Body(new ZodPipe(TypeDto)) d: z.infer<typeof TypeDto>) { return this.s.saveType(u, null, d); }

  @Roles('admin', 'inventory') @Put('product-types/:id')
  editType(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(TypeDto)) d: z.infer<typeof TypeDto>) { return this.s.saveType(u, id, d); }

  // Suppliers
  @Roles('admin', 'inventory') @Get('suppliers')
  suppliers(@Query('all') all?: string) { return this.s.suppliers(all === '1'); }

  @Roles('admin', 'inventory') @Get('suppliers/:id')
  supplier(@Param('id', ParseIntPipe) id: number) { return this.s.supplier(id); }

  @Roles('admin', 'inventory') @Post('suppliers')
  addSupplier(@CurrentUser() u: AuthUser, @Body(new ZodPipe(SupplierDto)) d: z.infer<typeof SupplierDto>) { return this.s.saveSupplier(u, null, d); }

  @Roles('admin', 'inventory') @Put('suppliers/:id')
  editSupplier(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(SupplierDto)) d: z.infer<typeof SupplierDto>) { return this.s.saveSupplier(u, id, d); }

  @Roles('admin', 'inventory') @Post('inwards')
  inward(@CurrentUser() u: AuthUser, @Body(new ZodPipe(InwardDto)) d: z.infer<typeof InwardDto>) { return this.s.inward(u, d); }

  @Roles('admin', 'inventory') @Get('inwards')
  inwards(@Query('from') from?: string, @Query('to') to?: string, @Query('supplier') supplier?: string) { return this.s.inwards(from, to, parseInt(supplier || '', 10) || undefined); }

  @Roles('admin', 'inventory') @Get('inwards/:id')
  getInward(@Param('id', ParseIntPipe) id: number) { return this.s.getInward(id); }

  @Roles('admin', 'pricing', 'cashier', 'inventory') @Get('products')
  products(@Query('q') q?: string, @Query('status') status?: string, @Query('category') category?: string, @Query('supplier') supplier?: string, @Query('type') type?: string) {
    return this.s.products(q, status, category, parseInt(supplier || '', 10) || undefined, parseInt(type || '', 10) || undefined);
  }

  @Roles('admin', 'pricing', 'cashier', 'inventory') @Get('products/scan/:code')
  scan(@Param('code') code: string) { return this.s.scan(code); }

  @Roles('admin', 'inventory') @Get('products/export')
  async exportStock(@Res() res: any) {
    const f = await this.s.stockCsv();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${f.name}"`);
    res.end(f.data);
  }

  @Roles('admin', 'inventory') @Get('tags/pdf')
  async tags(@CurrentUser() u: AuthUser, @Query('ids') ids: string, @Query('size') size: string | undefined, @Query('charges') charges: string | undefined, @Res() res: any) {
    const sz = size === 'label' || size === 'a4' || size === 'tag' ? size : 'jewel';
    sendPdf(res, await this.s.tagsPdf(u, idList(ids), sz, chargesOf(charges)));
  }

  /** Straight to the tag printer (TVS LP 46 Neo or any ZPL / TSPL printer) set up under Tag printer. */
  @Roles('admin', 'inventory') @Post('tags/print')
  print(@CurrentUser() u: AuthUser, @Body(new ZodPipe(PrintDto)) d: z.infer<typeof PrintDto>) { return this.s.printTags(u, d.ids, d.charges); }

  /** The printer commands as a file, to send to a printer by hand. */
  @Roles('admin', 'inventory') @Get('tags/prn')
  async prn(@CurrentUser() u: AuthUser, @Query('ids') ids: string, @Query('charges') charges: string | undefined, @Res() res: any) {
    const f = await this.s.tagPrn(u, idList(ids), chargesOf(charges));
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${f.name}"`);
    res.end(f.data);
  }

  // Tag printer settings
  @Roles('admin', 'inventory') @Get('tag-printer')
  tagPrinter() { return this.s.tagPrinterInfo(); }

  @Roles('admin', 'inventory') @Put('tag-printer')
  saveTagPrinter(@CurrentUser() u: AuthUser, @Body(new ZodPipe(TagSettingsBody)) d: z.infer<typeof TagSettingsBody>) { return this.s.saveTagSettings(u, d.settings ?? {}); }

  @Roles('admin', 'inventory') @Post('tag-printer/preview')
  preview(@Body(new ZodPipe(TagSettingsBody)) d: z.infer<typeof TagSettingsBody>) { return this.s.tagPreview(d.settings, d.productId, !!d.test); }

  @Roles('admin', 'inventory') @Get('tag-printer/printers')
  printers() { return this.s.printers(); }

  @Roles('admin', 'inventory') @Post('tag-printer/test')
  testPrint(@CurrentUser() u: AuthUser, @Body(new ZodPipe(TagSettingsBody)) d: z.infer<typeof TagSettingsBody>) { return this.s.testPrint(u, d.settings); }

  @Roles('admin', 'inventory') @Post('tag-printer/calibrate')
  calibrate(@CurrentUser() u: AuthUser, @Body(new ZodPipe(TagSettingsBody)) d: z.infer<typeof TagSettingsBody>) { return this.s.calibrate(u, d.settings); }

  /** Price slip for a scanned piece (80 mm, for a receipt printer). */
  @Roles('admin', 'pricing', 'cashier', 'inventory') @Get('products/:id/slip')
  async slip(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Res() res: any) {
    sendPdf(res, await this.s.priceSlip(u, id));
  }

  @Roles('admin', 'pricing', 'cashier', 'inventory') @Get('products/:id')
  product(@Param('id', ParseIntPipe) id: number) { return this.s.product(id); }

  @Roles('admin', 'inventory') @Post('products')
  create(@CurrentUser() u: AuthUser, @Body(new ZodPipe(ProductDto)) d: z.infer<typeof ProductDto>) { return this.s.saveProduct(u, null, d); }

  @Roles('admin', 'inventory') @Put('products/:id')
  update(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(ProductDto)) d: z.infer<typeof ProductDto>) { return this.s.saveProduct(u, id, d); }

  @Roles('admin', 'inventory') @Post('products/:id/rfid')
  rfid(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(RfidDto)) d: z.infer<typeof RfidDto>) { return this.s.linkRfid(u, id, d.rfid); }

  /** Stock is never deleted: withdraw a piece (wrong entry, sent back to the supplier) and bring it back if needed. */
  @Roles('admin', 'inventory') @Post('products/:id/withdraw')
  withdraw(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(WithdrawDto)) d: z.infer<typeof WithdrawDto>) { return this.s.withdraw(u, id, d.reason); }

  @Roles('admin', 'inventory') @Post('products/:id/restore')
  restore(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) { return this.s.restore(u, id); }

  @Roles('admin', 'inventory') @Delete('products/:id')
  remove() { throw new BadRequestException('Stock records are never deleted. Withdraw the piece instead.'); }
}
