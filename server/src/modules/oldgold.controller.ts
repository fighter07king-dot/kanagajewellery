import { Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, Roles } from '../common/decorators';
import { AuthUser } from '../common/security';
import { ZodPipe, zOptNum } from '../common/zod.pipe';
import { OldGoldService } from './oldgold.service';

const ID_TYPES = ['Aadhaar', 'PAN', 'Voter ID', 'Driving Licence', 'Passport'] as const;
const photo = z.string().max(1_000_000, 'The photo is too large').regex(/^data:image\/(jpeg|png);base64,/, 'The photo must be a JPEG or PNG image');

const QuoteDto = z.object({
  sellerName: z.string().trim().min(2, 'Enter the seller name').max(80),
  sellerPhone: z.string().trim().regex(/^[0-9]{10}$/, 'Enter the seller’s 10-digit mobile number'),
  sellerAddress: z.string().trim().max(200).optional().default(''),
  idType: z.enum(ID_TYPES, { errorMap: () => ({ message: 'Choose the ID proof type' }) }),
  idNumber: z.string().trim().min(4, 'Enter the ID proof number').max(30),
  goldRate: zOptNum,
  silverRate: zOptNum,
  lessCharges: zOptNum,
  priceNote: z.string().trim().max(300).optional().nullable(),
  items: z.array(z.object({
    description: z.string().trim().min(1, 'Enter a description').max(80),
    purity: z.enum(['24K', '22K', '20K', '18K', '14K', 'S925', 'S800']),
    grossWt: zOptNum,
    lessWt: zOptNum,
    touchPct: zOptNum,
  })).min(1, 'Add at least one item').max(30),
  photo: photo.optional().nullable(),
  idPhoto: photo.optional().nullable(),
});

const ReasonDto = z.object({ reason: z.string().trim().min(3, 'Enter a reason').max(300) });

const PayDto = z.object({
  payMode: z.enum(['Cash', 'UPI', 'Bank transfer', 'Cheque'], { errorMap: () => ({ message: 'Choose how the seller is paid' }) }),
  reference: z.string().trim().max(60).optional().default(''),
  declarationAccepted: z.literal(true, { errorMap: () => ({ message: 'The seller must accept the declaration' }) }),
  signature: z.string().min(100, 'The seller must sign before payment').max(600_000),
});

/**
 * Old gold buying:
 *   pricing / owner  → POST /old-gold/quotes            (photo, ID, items, price)
 *   cashier / owner  → POST /old-gold/quotes/:id/approve | reject
 *   cashier / owner  → POST /old-gold/quotes/:id/pay     (signature, payment → sealed voucher)
 */
@Controller('old-gold')
export class OldGoldController {
  constructor(private readonly s: OldGoldService) {}

  @Get('quotes')
  list(@CurrentUser() u: AuthUser, @Query('status') status?: string) { return this.s.list(u, status); }

  @Get('checks')
  checks(@Query('name') name = '', @Query('phone') phone = '', @Query('idType') idType = '', @Query('idNumber') idNumber = '', @Query('exclude') exclude = '') {
    // exclude = the quote being re-priced, so it is not reported as "another open quote"
    const ex = /^\d{1,9}$/.test(exclude) ? Number(exclude) : null;
    return this.s.checks(name.slice(0, 80), phone.slice(0, 15), idType.slice(0, 20), idNumber.slice(0, 30), ex);
  }

  @Get('quotes/:id')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) { return this.s.get(u, id); }

  @Roles('pricing', 'admin') @Post('quotes')
  create(@CurrentUser() u: AuthUser, @Body(new ZodPipe(QuoteDto)) d: z.infer<typeof QuoteDto>) { return this.s.create(u, d); }

  @Roles('pricing', 'admin') @Put('quotes/:id')
  revise(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(QuoteDto)) d: z.infer<typeof QuoteDto>) { return this.s.revise(u, id, d); }

  @Roles('cashier', 'admin') @Post('quotes/:id/approve')
  approve(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) { return this.s.decide(u, id, true); }

  @Roles('cashier', 'admin') @Post('quotes/:id/reject')
  reject(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(ReasonDto)) d: z.infer<typeof ReasonDto>) { return this.s.decide(u, id, false, d.reason); }

  @Post('quotes/:id/cancel')
  cancel(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(ReasonDto)) d: z.infer<typeof ReasonDto>) { return this.s.cancel(u, id, d.reason); }

  @Roles('cashier', 'admin') @Post('quotes/:id/pay')
  pay(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(PayDto)) d: z.infer<typeof PayDto>) { return this.s.pay(u, id, d); }
}
