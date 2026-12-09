import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { AuthUser, Role } from './security';

export const IS_PUBLIC = 'kj:public';
export const ROLES = 'kj:roles';
export const ALLOW_PENDING_PASSWORD = 'kj:allowPendingPassword';
export const ALLOW_LOCKED = 'kj:allowLocked';
export const STAFF_OK = 'kj:staffOk';

/** Route needs no login. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Route is limited to these roles. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);
/** Attendance-only staff may use this route (sign-in basics). Every other route is closed to them unless @Roles lists 'staff'. */
export const StaffOk = () => SetMetadata(STAFF_OK, true);
/** Route works while the screen is locked (me, unlock, sign out). */
export const AllowLocked = () => SetMetadata(ALLOW_LOCKED, true);
/** Route works even before a first-login password change. */
export const AllowPendingPassword = () => SetMetadata(ALLOW_PENDING_PASSWORD, true);

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest().user;
});
