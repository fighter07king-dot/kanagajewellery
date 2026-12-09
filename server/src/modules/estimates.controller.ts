import { Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, Roles } from '../common/decorators';
import { AuthUser } from '../common/security';
import { ZodPipe, zOptNum } from '../common/zod.pipe';
import { EstimatesService } from './estimates.service';

const ItemDto = z.object({
  productId: z.coerce.number().int().positive().optional().nullable(),
  description: z.string().trim().max(80).optional().default(''),
  purity: z.enum(['24K', '22K', '18K', 'S999', 'S925']).optional(),
  grossWt: zOptNum,
  stoneWt: zOptNum,
  vaPct: zOptNum,
  making: zOptNum,
  stoneAmount: zOptNum,
  huid: z.string().trim().toUpperCase().max(6).optional().nullable(),
  rate: zOptNum,
});

const EstimateDto = z.object({
  customer: z.object({
    name: z.string().trim().min(1, 'Enter the customer name').max(80),
    phone: z.string().trim().regex(/^[0-9]{10}$/, 'Enter a 10-digit mobile number'),
    address: z.string().trim().max(200).optional().default(''),
    pan: z.string().trim().toUpperCase().max(10).optional().nullable(),
  }),
  discount: zOptNum,
  nonGstDiscount: zOptNum,
  rateNote: z.string().trim().max(300).optional().nullable(),
  items: z.array(ItemDto).min(1, 'Add at least one item').max(60),
});

const RateDecisionDto = z.object({
  approve: z.boolean(),
  rates: z.array(z.object({ lineNo: z.coerce.number().int().positive(), rate: z.coerce.number().positive('Rate must be more than zero') })).max(60).optional(),
  reason: z.string().trim().max(300).optional(),
  discount: zOptNum,
  nonGstDiscount: zOptNum,
});

const RejectDto = z.object({ reason: z.string().trim().min(3, 'Enter a reason for sending it back').max(300) });

const BillDto = z.object({
  billType: z.enum(['gst', 'non_gst'], { errorMap: () => ({ message: 'Choose the bill type: GST or Non-GST' }) }).default('gst'),
  payments: z.array(z.object({
    mode: z.enum(['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque']),
    amount: z.coerce.number().positive('Payment amounts must be more than zero'),
    reference: z.string().trim().max(60).optional().default(''),
  })).max(6),
});

@Controller('estimates')
export class EstimatesController {
  constructor(private readonly s: EstimatesService) {}

  @Get()
  list(@CurrentUser() u: AuthUser, @Query('status') status?: string) { return this.s.list(u, status); }

  @Get(':id')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) { return this.s.get(u, id); }

  @Roles('pricing', 'admin') @Post()
  create(@CurrentUser() u: AuthUser, @Body(new ZodPipe(EstimateDto)) d: z.infer<typeof EstimateDto>) { return this.s.create(u, d); }

  @Roles('pricing', 'admin') @Put(':id')
  revise(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(EstimateDto)) d: z.infer<typeof EstimateDto>) {
    return this.s.revise(u, id, d);
  }

  @Roles('cashier', 'admin') @Post(':id/approve')
  approve(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) { return this.s.decide(u, id, true); }

  @Roles('cashier', 'admin') @Post(':id/reject')
  reject(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(RejectDto)) d: z.infer<typeof RejectDto>) {
    return this.s.decide(u, id, false, d.reason);
  }

  @Roles('admin') @Post(':id/rate-decision')
  rateDecision(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(RateDecisionDto)) d: z.infer<typeof RateDecisionDto>) {
    return this.s.decideRate(u, id, d);
  }

  @Roles('cashier', 'admin') @Post(':id/bill')
  bill(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(BillDto)) d: z.infer<typeof BillDto>) {
    return this.s.bill(u, id, d.payments, d.billType);
  }
}
