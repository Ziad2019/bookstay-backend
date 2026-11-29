// Path: src/auth/decorators/auth.decorators.ts
import {
  createParamDecorator,
  ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import { UserRole } from '../../modules/users/enums/user.enums';
// import { UserRole } from '../users/enums/user-role.enum';

export const IS_PUBLIC_KEY = 'isPublic';
/**
 * Marks a controller or route as public (bypasses JwtAuthGuard)
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export const ROLES_KEY = 'roles';
/**
 * Restricts a route to specific roles: e.g. @Roles(UserRole.OWNER, UserRole.ADMIN)
 */
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);

/**
 * Extracts the authenticated user from req.user in controllers:
 * Example: @CurrentUser() user: AuthenticatedUser
 * Or single field: @CurrentUser('id') userId: string
 */
export const CurrentUser = createParamDecorator(
  (data: string | undefined, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest();
    const user = request.user;
    return data ? user?.[data] : user;
  },
);