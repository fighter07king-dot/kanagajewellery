import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query, Req, Res } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, Roles } from '../common/decorators';
import { AuthUser } from '../common/security';
import { ZodPipe } from '../common/zod.pipe';
import { AttendanceService } from './attendance.service';

const PunchDto = z.object({
  action: z.enum(['in', 'out']),
  lat: z.number({ invalid_type_error: 'Location not received' }).min(-90).max(90),
  lng: z.number({ invalid_type_error: 'Location not received' }).min(-180).max(180),
  accuracy: z.number().positive().max(100000),
  ageMs: z.number().min(-600000).max(86400000),
  selfie: z.string().max(1_000_000, 'The selfie is too large').regex(/^data:image\/(jpeg|png);base64,/, 'The selfie must be a photo').optional().nullable(),
});
const hhmm = (what: string) => z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, `${what}: use HH:MM`);
const optCoord = (min: number, max: number) => z.union([z.literal(''), z.null(), z.coerce.number().min(min).max(max)]).transform((v) => (v === '' || v == null ? null : Math.round(Number(v) * 1e6) / 1e6));
const SettingsDto = z.object({
  // Every field is optional: whatever is left out keeps its saved value.
  lat: optCoord(-90, 90).optional(),
  lng: optCoord(-180, 180).optional(),
  radiusM: z.coerce.number().int().min(10, 'Radius: at least 10 m').max(5000, 'Radius: at most 5000 m').optional(),
  maxAccuracyM: z.coerce.number().int().min(5, 'GPS accuracy limit: at least 5 m').max(2000).optional(),
  geofence: z.boolean().optional(),
  selfieRequired: z.boolean().optional(),
  label: z.string().trim().max(60).optional(),
  start: hhmm('Opening time').optional(),
  end: hhmm('Closing time').optional(),
  graceMin: z.coerce.number().int().min(0, 'Grace: 0 to 180 minutes').max(180, 'Grace: 0 to 180 minutes').optional(),
  openBeforeMin: z.coerce.number().int().min(0, 'Check-in opens: 0 to 360 minutes before').max(360, 'Check-in opens: 0 to 360 minutes before').optional(),
  halfDayHours: z.coerce.number().min(0, 'Half day: 0 to 12 hours').max(12, 'Half day: 0 to 12 hours').optional(),
  weekOff: z.array(z.number().int().min(1).max(7)).max(7).optional(),
});
const CloseDto = z.object({ time: z.string().min(10).max(40), note: z.string().trim().min(3, 'Enter a reason').max(200) });

const isDate = (v?: string) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);

@Controller('attendance')
export class AttendanceController {
  constructor(private readonly s: AttendanceService) {}

  // ---------- Employees ----------
  @Roles('staff', 'pricing', 'cashier', 'inventory') @Get('me')
  me(@CurrentUser() u: AuthUser) { return this.s.me(u); }

  @Roles('staff', 'pricing', 'cashier', 'inventory') @Post('punch')
  punch(@CurrentUser() u: AuthUser, @Body(new ZodPipe(PunchDto)) d: z.infer<typeof PunchDto>, @Req() req: any) { return this.s.punch(u, d.action, d, req); }

  // ---------- Owner ----------
  @Roles('admin') @Get('day')
  day(@Query('date') date?: string) {
    if (!isDate(date)) throw new BadRequestException('Choose a valid date.');
    return this.s.day(date!);
  }

  @Roles('admin') @Get('month')
  month(@Query('month') month?: string) {
    if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new BadRequestException('Choose a valid month.');
    return this.s.month(month);
  }

  @Roles('admin') @Get('selfie/:id')
  selfie(@Param('id', ParseIntPipe) id: number) { return this.s.selfie(id); }

  @Roles('admin') @Post(':id/close')
  close(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(CloseDto)) d: z.infer<typeof CloseDto>) { return this.s.close(u, id, d.time, d.note); }

  @Roles('admin') @Get('settings')
  settings() { return this.s.settings(); }

  @Roles('admin') @Put('settings')
  update(@CurrentUser() u: AuthUser, @Body(new ZodPipe(SettingsDto)) d: z.infer<typeof SettingsDto>) { return this.s.updateSettings(u, d); }

  @Roles('admin') @Get('export')
  async export(@Query('from') from: string, @Query('to') to: string, @Res() res: any) {
    if (!isDate(from) || !isDate(to) || from > to) throw new BadRequestException('Choose a valid from and to date.');
    const file = await this.s.csv(from, to);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`);
    res.end(file.data);
  }
}
