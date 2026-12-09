import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AllowPendingPassword, CurrentUser, Roles } from '../common/decorators';
import { AuthUser } from '../common/security';
import { ZodPipe, zPhone } from '../common/zod.pipe';
import { MastersService } from './masters.service';

const rate = z.coerce.number({ invalid_type_error: 'must be a number' }).positive('must be more than zero').max(10000000);
const RatesDto = z.object({ g24: rate, g22: rate, g18: rate, s999: rate, s925: rate, oldG24: rate, oldSilver: rate });

const ApprovalsDto = z.object({ approveNonGstDiscount: z.boolean(), approveDiscount: z.boolean(), approveTagCharges: z.boolean().optional() });
const SettingsDto = z.object({
  shopName: z.string().trim().min(2, 'Enter the shop name').max(80),
  address: z.string().trim().max(200),
  phone: z.string().trim().max(40),
  gstin: z.string().trim().toUpperCase().refine((v) => v === '' || /^[0-9]{2}[A-Z0-9]{13}$/.test(v), 'GSTIN must be 15 characters'),
  gstPct: z.coerce.number().min(0).max(28),
  terms: z.string().trim().max(600),
});

const username = z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,32}$/, 'Username: 3–32 letters, numbers, dot, dash or underscore');
const password = z.string().max(100).refine((v) => v.length >= 8 && /[A-Za-z]/.test(v) && /\d/.test(v), 'Password: at least 8 characters with letters and numbers');
const role = z.enum(['admin', 'pricing', 'cashier', 'staff', 'inventory']);
const mobile = z.string().trim().regex(/^([6-9]\d{9})?$/, 'Mobile: 10 digits starting with 6–9').default('');
const designation = z.string().trim().max(40).default('');
const CreateUserDto = z.object({ username, name: z.string().trim().min(2, 'Enter the full name').max(60), role, password, mobile, designation });
const BulkUsersDto = z.object({
  role: z.enum(['staff', 'pricing', 'cashier', 'inventory']).default('staff'),
  employees: z.array(z.object({ name: z.string().trim().min(2, 'Enter each full name').max(60), mobile, designation })).min(1, 'Add at least one employee').max(100),
});
const UpdateUserDto = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  role: role.optional(),
  active: z.boolean().optional(),
  password: password.optional().or(z.literal('').transform(() => undefined)),
  mobile: mobile.optional(),
  designation: z.string().trim().max(40).optional(),
  // Own working hours for attendance; both blank = shop timings.
  shiftStart: z.union([z.literal(''), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Shift start: use HH:MM')]).optional(),
  shiftEnd: z.union([z.literal(''), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Shift end: use HH:MM')]).optional(),
});

@Controller()
export class MastersController {
  constructor(private readonly m: MastersService) {}

  @AllowPendingPassword()
  @Roles('admin', 'pricing', 'cashier', 'inventory') @Get('meta')
  meta() { return this.m.meta(); }

  // Settings
  @Roles('admin') @Get('settings')
  settings() { return this.m.settings(); }

  @Roles('admin') @Put('settings')
  updateSettings(@CurrentUser() u: AuthUser, @Body(new ZodPipe(SettingsDto)) d: z.infer<typeof SettingsDto>) { return this.m.updateSettings(u, d); }

  @Roles('admin') @Put('settings/approvals')
  updateApprovals(@CurrentUser() u: AuthUser, @Body(new ZodPipe(ApprovalsDto)) d: z.infer<typeof ApprovalsDto>) { return this.m.updateApprovals(u, d); }

  // Rates
  @Roles('admin', 'pricing', 'cashier', 'inventory') @Get('rates')
  async rates() { return { current: await this.m.currentRates(), history: await this.m.rateHistory() }; }

  @Roles('admin') @Post('rates')
  setRates(@CurrentUser() u: AuthUser, @Body(new ZodPipe(RatesDto)) d: z.infer<typeof RatesDto>) { return this.m.setRates(u, d); }

  // Users
  @Roles('admin') @Get('users')
  users() { return this.m.users(); }

  @Roles('admin') @Post('users')
  createUser(@CurrentUser() u: AuthUser, @Body(new ZodPipe(CreateUserDto)) d: z.infer<typeof CreateUserDto>) { return this.m.createUser(u, d); }

  /** Many employees at once (salespeople): usernames and temporary passwords are made by the server and shown once. */
  @Roles('admin') @Post('users/bulk')
  bulkUsers(@CurrentUser() u: AuthUser, @Body(new ZodPipe(BulkUsersDto)) d: z.infer<typeof BulkUsersDto>) { return this.m.bulkUsers(u, d.role, d.employees); }

  @Roles('admin') @Patch('users/:id')
  updateUser(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(UpdateUserDto)) d: z.infer<typeof UpdateUserDto>) {
    return this.m.updateUser(u, id, d);
  }

  @Roles('pricing', 'admin') @Get('customers/:phone')
  customer(@Param('phone', new ZodPipe(zPhone)) phone: string) { return this.m.customerByPhone(phone); }

  // Audit
  @Roles('admin') @Get('audit')
  audit(@Query('limit') limit = '100', @Query('offset') offset = '0', @Query('q') q?: string) {
    return this.m.audit_log(Math.min(500, Number(limit) || 100), Number(offset) || 0, q);
  }
}
