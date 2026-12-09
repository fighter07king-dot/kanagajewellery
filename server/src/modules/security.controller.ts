import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, Roles } from '../common/decorators';
import { AuthUser } from '../common/security';
import { ZodPipe } from '../common/zod.pipe';
import { SecurityService } from './security.service';

const time = z.union([z.literal(''), z.null(), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 09:00')]).transform((v) => v || null);
const SettingsDto = z.object({
  lockMinutes: z.coerce.number().int().min(1, 'Screen lock: at least 1 minute').max(240),
  sessionIdleMinutes: z.coerce.number().int().min(5, 'Auto sign-out: at least 5 minutes').max(720),
  singleSession: z.boolean(),
  staffHoursFrom: time,
  staffHoursTo: time,
});
const UnlockDto = z.object({ username: z.string().trim().min(1).max(60) });
const isDate = (v?: string) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
const date = (v?: string) => { if (!isDate(v)) throw new BadRequestException('Choose a valid date.'); return v!; };

@Roles('admin')
@Controller('security')
export class SecurityController {
  constructor(private readonly s: SecurityService) {}

  @Get('overview')
  overview(@Query('date') d?: string, @Req() req?: any) { return this.s.overview(date(d), !!req?.secure); }

  @Get('sessions')
  sessions(@Query('date') d?: string, @Query('userId') userId?: string) { return this.s.sessions(date(d), userId ? Number(userId) || undefined : undefined); }

  @Get('attempts')
  attempts(@Query('date') d?: string, @Query('failed') failed?: string) { return this.s.attempts(date(d), failed === '1'); }

  @Post('sessions/:id/end')
  end(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) { return this.s.endSession(u, id); }

  @Post('unlock')
  unlock(@CurrentUser() u: AuthUser, @Body(new ZodPipe(UnlockDto)) d: z.infer<typeof UnlockDto>) { return this.s.unlockLogin(u, d.username); }

  @Get('settings')
  settings() { return this.s.settings(); }

  @Put('settings')
  update(@CurrentUser() u: AuthUser, @Body(new ZodPipe(SettingsDto)) d: z.infer<typeof SettingsDto>) { return this.s.updateSettings(u, d); }
}
