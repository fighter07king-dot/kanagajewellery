import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';

/**
 * Turns every error into { statusCode, message } with a message staff can read.
 * Business-rule errors raised inside PostgreSQL (SQLSTATE P0001) are shown as-is.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly log = new Logger('Error');

  catch(ex: any, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    const send = (status: number, message: string, retryAfter?: number) => {
      if (retryAfter) res.setHeader('Retry-After', String(retryAfter));
      return res.status(status).json(retryAfter ? { statusCode: status, message, retryAfter } : { statusCode: status, message });
    };

    if (ex instanceof HttpException) {
      const r = ex.getResponse() as any;
      const msg = typeof r === 'string' ? r : Array.isArray(r?.message) ? r.message.join(', ') : r?.message || ex.message;
      return send(ex.getStatus(), msg, typeof r?.retryAfter === 'number' ? r.retryAfter : undefined);
    }
    switch (ex?.code) {
      case 'P0001': return send(400, String(ex.message));
      case '42501': return send(403, 'You are not allowed to do this.');
      case '23505': return send(409, 'This record already exists.');
      case '23503': return send(409, 'This record is in use and cannot be removed.');
      case '22P02':
      case '22003': return send(400, 'One of the numbers entered is not valid.');
      case '23514': return send(400, 'A value entered is outside the allowed range.');
      case '40001':
      case '40P01': return send(409, 'Another counter was saving at the same moment. Please try again.');
    }
    this.log.error(ex?.stack || String(ex));
    return send(500, 'Something went wrong. Please try again.');
  }
}
