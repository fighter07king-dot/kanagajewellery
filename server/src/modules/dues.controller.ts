import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Query, Res } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, Roles } from '../common/decorators';
import { AuthUser } from '../common/security';
import { ZodPipe } from '../common/zod.pipe';
import { sendPdf } from './documents.controller';
import { DueFilter, DuesService } from './dues.service';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the due date');
const RequestDto = z.object({
  billType: z.enum(['gst', 'non_gst'], { errorMap: () => ({ message: 'Choose the bill type: GST or Non-GST' }) }),
  paidNow: z.coerce.number({ invalid_type_error: 'Enter the amount paid now (0 if nothing)' }).min(0, 'Amount paid now cannot be negative'),
  dueDate: isoDate,
  note: z.string().trim().min(3, 'Enter a reason for the admin (at least 3 letters)').max(300),
});
const DecideDto = z.object({ note: z.string().trim().max(300).optional() });
const ReceiveDto = z.object({
  payments: z.array(z.object({
    mode: z.enum(['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque']),
    amount: z.coerce.number().positive('Payment amounts must be more than zero'),
    reference: z.string().trim().max(60).optional().default(''),
  })).min(1, 'Enter the amount received').max(6),
  note: z.string().trim().max(200).optional(),
});
const FILTERS: DueFilter[] = ['open', 'overdue', 'cleared', 'all'];
const filterOf = (f?: string): DueFilter => (FILTERS.includes(f as DueFilter) ? (f as DueFilter) : 'open');

/** Credit sales and pending dues (cashier and owner). */
@Controller()
export class DuesController {
  constructor(private readonly s: DuesService) {}

  @Roles('cashier', 'admin') @Post('estimates/:id/credit')
  request(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(RequestDto)) d: z.infer<typeof RequestDto>) {
    return this.s.request(u, id, d);
  }

  @Roles('cashier', 'admin') @Get('credit-requests')
  requests(@CurrentUser() u: AuthUser, @Query('status') status?: string) { return this.s.requests(u, status); }

  @Roles('admin') @Post('credit-requests/:id/approve')
  approve(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(DecideDto)) d: z.infer<typeof DecideDto>) {
    return this.s.decide(u, id, true, d.note);
  }

  @Roles('admin') @Post('credit-requests/:id/reject')
  reject(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(DecideDto)) d: z.infer<typeof DecideDto>) {
    if (!d.note || d.note.length < 3) throw new BadRequestException('Enter a reason for rejecting');
    return this.s.decide(u, id, false, d.note);
  }

  @Roles('cashier', 'admin') @Post('credit-requests/:id/cancel')
  cancel(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(DecideDto)) d: z.infer<typeof DecideDto>) {
    return this.s.cancel(u, id, d.note);
  }

  @Roles('cashier', 'admin') @Get('dues')
  list(@Query('filter') f?: string, @Query('q') q?: string) { return this.s.list(filterOf(f), q); }

  @Roles('cashier', 'admin') @Get('dues/summary')
  summary() { return this.s.summary(); }

  @Roles('cashier', 'admin') @Get('dues/export')
  async export(@Query('filter') f: string | undefined, @Res() res: any) {
    const file = await this.s.csv(filterOf(f));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`);
    res.end(file.data);
  }

  @Roles('cashier', 'admin') @Get('dues/customer/:phone')
  customer(@Param('phone') phone: string) {
    if (!/^\d{10}$/.test(phone)) throw new BadRequestException('Enter a 10-digit mobile number');
    return this.s.customer(phone);
  }

  @Roles('cashier', 'admin') @Get('dues/receipts/:id')
  receipt(@Param('id', ParseIntPipe) id: number) { return this.s.receipt(id); }

  @Roles('cashier', 'admin') @Get('dues/receipts/:id/pdf')
  async receiptPdf(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Res() res: any) { sendPdf(res, await this.s.receiptPdf(id, u)); }

  @Roles('cashier', 'admin') @Get('dues/:billId')
  get(@Param('billId', ParseIntPipe) id: number) { return this.s.get(id); }

  @Roles('cashier', 'admin') @Post('dues/:billId/receive')
  receive(@CurrentUser() u: AuthUser, @Param('billId', ParseIntPipe) id: number, @Body(new ZodPipe(ReceiveDto)) d: z.infer<typeof ReceiveDto>) {
    return this.s.receive(u, id, d.payments, d.note);
  }
}
