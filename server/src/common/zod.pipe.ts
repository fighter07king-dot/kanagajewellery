import { BadRequestException, PipeTransform } from '@nestjs/common';
import { z, ZodTypeAny } from 'zod';

/** Validates a request body against a zod schema and returns the parsed value. */
export class ZodPipe<S extends ZodTypeAny> implements PipeTransform<unknown, z.infer<S>> {
  constructor(private readonly schema: S) {}
  transform(value: unknown): z.infer<S> {
    const r = this.schema.safeParse(value);
    if (!r.success) {
      const issue = r.error.issues[0];
      // Custom messages ("Enter the customer name") are shown as written; generic ones get the field name.
      const generic = /^(Required|Invalid|Expected|String must|Number must|Array must|must |cannot |is too)/.test(issue.message);
      const field = issue.path.filter((p) => typeof p === 'string').pop();
      const label = field ? String(field).replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()) : '';
      const row = issue.path.find((p) => typeof p === 'number');
      const prefix = generic && label ? `${row !== undefined ? `Item ${Number(row) + 1} – ` : ''}${label}: ` : '';
      throw new BadRequestException(`${prefix}${issue.message}`);
    }
    return r.data;
  }
}

// Shared field helpers ------------------------------------------------
export const zMoney = z.coerce.number({ invalid_type_error: 'must be a number' }).min(0, 'cannot be negative').max(1e10, 'is too large');
export const zWeight = z.coerce.number({ invalid_type_error: 'must be a number' }).min(0, 'cannot be negative').max(100000, 'is too large');
export const zOptNum = z.union([z.literal(''), z.null(), z.undefined(), z.coerce.number()]).transform((v) => (v === '' || v == null ? null : Number(v)));
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)');
export const zPhone = z.string().trim().regex(/^[0-9]{10}$/, 'enter a 10-digit mobile number');
