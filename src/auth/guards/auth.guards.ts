// Path: src/auth/guards/auth.guards.ts
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { IS_PUBLIC_KEY, ROLES_KEY } from '../decorators/auth.decorators';
import { AuthenticatedUser } from '../interfaces/jwt-payload.interface';
import { UserRole, UserStatus } from '../../modules/users/enums/user.enums';

/**
 * 1. Local Guard (Email/Phone + Password)
 */
@Injectable()
export class LocalAuthGuard extends AuthGuard('local') {}

/**
 * 2. JWT Access Guard (Supports @Public() routes)
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }
    return super.canActivate(context);
  }
}

/**
 * 3. JWT Refresh Token Guard
 */
@Injectable()
export class JwtRefreshGuard extends AuthGuard('jwt-refresh') {}

/**
 * 4. Google OAuth Guard
 */
@Injectable()
export class GoogleAuthGuard extends AuthGuard('google') {}

/**
 * 5. Role-Based Access Control (RBAC) Guard (SRS NFR-07)
 * Enforces @Roles(UserRole.OWNER, UserRole.ADMIN, etc.)
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<UserRole[]>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user: AuthenticatedUser | undefined = request.user;

    if (!user) {
      throw new ForbiddenException('Authentication required');
    }

    if (!requiredRoles.includes(user.role)) {
      throw new ForbiddenException(
        'You do not have permission to access this resource (Insufficient role permissions)',
      );
    }

    return true;
  }
}

/**
 * 6. Approved Owner Guard
 * Ensures an Owner has completed KYC review (status === ACTIVE) before publishing properties
 */
@Injectable()
export class ApprovedOwnerGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const user: AuthenticatedUser | undefined = request.user;

    if (!user || user.role !== UserRole.OWNER) {
      throw new ForbiddenException('Owner account required');
    }

    if (user.status !== UserStatus.ACTIVE) {
      throw new ForbiddenException(
        'Your owner account is still under review (pending_review) or requires additional documents before you can publish properties.',
      );
    }

    return true;
  }
}