import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Query, Res } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, Roles } from '../common/decorators';
import { AuthUser } from '../common/security';
import { ZodPipe } from '../common/zod.pipe';
import { DataService } from './data.service';

const password = z.string().min(1, 'Enter your password').max(100);
const RequestDto = z.object({
  scope: z.enum(['transactions', 'everything'], { errorMap: () => ({ message: 'Choose what to delete' }) }),
  resetNumbering: z.boolean().default(false),
  reason: z.string().trim().min(5, 'Enter the reason for deleting the data').max(300),
  password,
});
const VoteDto = z.object({ approve: z.boolean(), note: z.string().trim().max(300).optional(), password });
const ExecuteDto = z.object({ password, confirm: z.string().max(40) });

/** Owner tools: full backup download (Excel / PDF) and delete-all-data with every admin's approval. */
@Roles('admin')
@Controller('data')
export class DataController {
  constructor(private readonly s: DataService) {}

  @Get('export')
  async export(@CurrentUser() u: AuthUser, @Query('format') format: string, @Res() res: any) {
    if (format !== 'xlsx' && format !== 'pdf') throw new BadRequestException('Choose Excel or PDF.');
    const file = format === 'xlsx' ? await this.s.exportXlsx(u) : await this.s.exportPdf(u);
    res.setHeader('Content-Type', format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.end(file.data);
  }

  @Get('wipe')
  status() { return this.s.wipeStatus(); }

  @Post('wipe')
  request(@CurrentUser() u: AuthUser, @Body(new ZodPipe(RequestDto)) d: z.infer<typeof RequestDto>) { return this.s.wipeRequest(u, d); }

  @Post('wipe/:id/vote')
  vote(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(VoteDto)) d: z.infer<typeof VoteDto>) { return this.s.wipeVote(u, id, d); }

  @Post('wipe/:id/cancel')
  cancel(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) { return this.s.wipeCancel(u, id); }

  @Post('wipe/:id/execute')
  execute(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(ExecuteDto)) d: z.infer<typeof ExecuteDto>) { return this.s.wipeExecute(u, id, d); }
}
