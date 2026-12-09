import { Body, Controller, Get, Post, Req, Res } from '@nestjs/common';
import { z } from 'zod';
import { AllowLocked, AllowPendingPassword, CurrentUser, Public, StaffOk } from '../common/decorators';
import { AuthUser, PASSWORD_RULE, strongPassword } from '../common/security';
import { ZodPipe } from '../common/zod.pipe';
import { AuthService } from './auth.service';

const username = z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,32}$/, 'Username: 3–32 letters, numbers, dot, dash or underscore');
const password = z.string().max(100).refine(strongPassword, PASSWORD_RULE);

const LoginDto = z.object({
  username: z.string().trim().min(1, 'Enter your username').max(60),
  password: z.string().min(1, 'Enter your password').max(100),
  counter: z.enum(['admin', 'pricing', 'cashier', 'staff', 'inventory'], { errorMap: () => ({ message: 'Choose your counter' }) }),
});
const SetupDto = z.object({
  code: z.string().trim().min(6, 'Enter the setup code from the server window').max(12),
  shopName: z.string().trim().min(2, 'Enter the shop name').max(80),
  name: z.string().trim().min(2, 'Enter your full name').max(60),
  username,
  password,
});
const UnlockDto = z.object({ password: z.string().min(1, 'Enter your password').max(100) });
const ChangePasswordDto = z.object({ current: z.string().min(1, 'Enter your current password').max(100), next: password });

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public() @Get('setup')
  async setupStatus() { return { needsSetup: await this.auth.needsSetup(), shopName: await this.auth.shopName() }; }

  @Public() @Post('setup')
  setup(@Body(new ZodPipe(SetupDto)) d: z.infer<typeof SetupDto>, @Req() req: any, @Res({ passthrough: true }) res: any) {
    return this.auth.setup(d, req, res);
  }

  @Public() @Post('login')
  login(@Body(new ZodPipe(LoginDto)) d: z.infer<typeof LoginDto>, @Req() req: any, @Res({ passthrough: true }) res: any) {
    return this.auth.login(d.username, d.password, d.counter, req, res);
  }

  @StaffOk() @AllowLocked() @AllowPendingPassword() @Get('me')
  me(@CurrentUser() user: AuthUser) { return user; }

  @StaffOk() @AllowLocked() @AllowPendingPassword() @Post('logout')
  logout(@CurrentUser() user: AuthUser, @Req() req: any, @Res({ passthrough: true }) res: any) { return this.auth.logout(user, req, res); }

  @StaffOk() @AllowLocked() @AllowPendingPassword() @Post('unlock')
  unlock(@CurrentUser() user: AuthUser, @Body(new ZodPipe(UnlockDto)) d: z.infer<typeof UnlockDto>, @Req() req: any, @Res({ passthrough: true }) res: any) {
    return this.auth.unlock(user, d.password, req, res);
  }

  @StaffOk() @AllowPendingPassword() @Post('lock')
  lock(@CurrentUser() user: AuthUser) { return this.auth.lock(user); }

  @StaffOk() @AllowPendingPassword() @Post('change-password')
  changePassword(@CurrentUser() user: AuthUser, @Body(new ZodPipe(ChangePasswordDto)) d: z.infer<typeof ChangePasswordDto>) {
    return this.auth.changePassword(user, d.current, d.next);
  }
}
