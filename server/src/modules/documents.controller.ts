import { Controller, Get, Param, ParseIntPipe, Query, Res } from '@nestjs/common';
import { CurrentUser, Roles } from '../common/decorators';
import { AuthUser } from '../common/security';
import { DocumentsService } from './documents.service';

function sendPdf(res: any, file: { name: string; data: Buffer }) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${file.name}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.end(file.data);
}

@Controller()
export class DocumentsController {
  constructor(private readonly s: DocumentsService) {}

  @Roles('admin', 'cashier') @Get('bills')
  bills(@Query('q') q?: string, @Query('from') from?: string, @Query('to') to?: string, @Query('type') type?: string) { return this.s.listBills(q, from, to, type); }

  @Roles('admin', 'cashier') @Get('bills/:id')
  bill(@Param('id', ParseIntPipe) id: number) { return this.s.getBill(id); }

  @Roles('admin', 'cashier') @Get('bills/:id/pdf')
  async billPdf(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Res() res: any) { sendPdf(res, await this.s.billPdf(id, u)); }

  @Roles('admin', 'cashier') @Get('vouchers')
  vouchers(@Query('q') q?: string, @Query('from') from?: string, @Query('to') to?: string) { return this.s.listVouchers(q, from, to); }

  @Roles('admin', 'cashier') @Get('vouchers/:id')
  voucher(@Param('id', ParseIntPipe) id: number) { return this.s.getVoucher(id); }

  // Vouchers are created only by paying an approved old gold quote (see oldgold.controller.ts).

  @Roles('admin', 'cashier') @Get('vouchers/:id/pdf')
  async voucherPdf(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Res() res: any) { sendPdf(res, await this.s.voucherPdf(id, u)); }
}

export { sendPdf };
