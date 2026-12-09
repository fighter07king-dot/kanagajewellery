import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query, Res } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, Roles } from '../common/decorators';
import { AuthUser } from '../common/security';
import { ZodPipe, zDate, zMoney, zWeight } from '../common/zod.pipe';
import { ReportsService } from './reports.service';
import { sendPdf } from './documents.controller';

const OpeningDto = z.object({ date: zDate, amount: zMoney, goldG: zWeight.default(0), silverG: zWeight.default(0) });
const EntryDto = z.object({
  date: zDate.optional().nullable(),
  direction: z.enum(['in', 'out'], { errorMap: () => ({ message: 'Choose In or Out' }) }),
  category: z.string().trim().min(2, 'Choose the entry type').max(40),
  description: z.string().trim().min(2, 'Enter the details (who / what)').max(200),
  metal: z.enum(['Gold', 'Silver']).optional().nullable(),
  purity: z.string().trim().max(20).optional().nullable(),
  grams: zWeight.optional().nullable(),
  amount: zMoney.optional().nullable(),
  payMode: z.enum(['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque']).optional().nullable(),
  reference: z.string().trim().max(60).optional().nullable(),
});
const CancelDto = z.object({ reason: z.string().trim().min(3, 'Enter the reason for cancelling').max(200) });

const isDate = (v?: string) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
function range(from?: string, to?: string) {
  if (!isDate(from) || !isDate(to)) throw new BadRequestException('Choose a valid from and to date.');
  if (from! > to!) throw new BadRequestException('From date must be before to date.');
  return [from!, to!] as const;
}

@Controller('reports')
export class ReportsController {
  constructor(private readonly s: ReportsService) {}

  @Roles('admin') @Get('dashboard')
  dashboard() { return this.s.dashboard(); }

  @Roles('admin') @Get('sales-summary')
  salesSummary(@Query('from') from?: string, @Query('to') to?: string) { return this.s.salesSummary(...range(from, to)); }

  @Roles('admin', 'cashier') @Get('daybook')
  daybook(@Query('date') date?: string) {
    if (!isDate(date)) throw new BadRequestException('Choose a valid date.');
    return this.s.daybook(date!);
  }

  @Roles('admin', 'cashier') @Put('daybook/opening')
  opening(@CurrentUser() u: AuthUser, @Body(new ZodPipe(OpeningDto)) d: z.infer<typeof OpeningDto>) { return this.s.setOpening(u, d.date, d.amount, d.goldG, d.silverG); }

  @Roles('admin', 'cashier') @Post('daybook/entries')
  addEntry(@CurrentUser() u: AuthUser, @Body(new ZodPipe(EntryDto)) d: z.infer<typeof EntryDto>) { return this.s.addEntry(u, d); }

  @Roles('admin', 'cashier') @Post('daybook/entries/:id/cancel')
  cancelEntry(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(CancelDto)) d: z.infer<typeof CancelDto>) { return this.s.cancelEntry(u, id, d.reason); }

  @Roles('admin', 'cashier') @Get('daybook/pdf')
  async daybookPdf(@CurrentUser() u: AuthUser, @Query('date') date: string, @Res() res: any) {
    if (!isDate(date)) throw new BadRequestException('Choose a valid date.');
    sendPdf(res, await this.s.daybookPdf(u, date));
  }

  @Roles('admin') @Get('gst')
  gst(@Query('from') from?: string, @Query('to') to?: string) { return this.s.gst(...range(from, to)); }

  @Roles('admin') @Get('export')
  async export(@Query('kind') kind: string, @Query('from') from: string, @Query('to') to: string, @Query('status') status: string | undefined, @Res() res: any) {
    if (!['bills', 'vouchers', 'gst', 'estimates'].includes(kind)) throw new BadRequestException('Unknown report.');
    const [f, t] = range(from, to);
    const file = await this.s.csv(kind as 'bills' | 'vouchers' | 'gst' | 'estimates', f, t, status);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`);
    res.end(file.data);
  }

  /** Sales register / old gold purchase register as PDF for any period. */
  @Roles('admin') @Get('register-pdf')
  async registerPdf(@CurrentUser() u: AuthUser, @Query('kind') kind: string, @Query('from') from: string, @Query('to') to: string, @Res() res: any) {
    if (kind !== 'sales' && kind !== 'purchases') throw new BadRequestException('Unknown register.');
    const [f, t] = range(from, to);
    sendPdf(res, await this.s.registerPdf(u, kind, f, t));
  }
}
