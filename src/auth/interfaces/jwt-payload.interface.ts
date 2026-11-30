import { UserRole, UserStatus } from '../../modules/users/enums/user.enums';

export interface JwtPayload {
  sub: string; // User UUID
  email: string;
  phone: string | null;
  role: UserRole;
  status: UserStatus;
  token_type: 'access' | 'refresh' | '2fa_temp';
  family_id?: string;
  iat?: number;
  exp?: number;
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  phone: string | null;
  role: UserRole;
  status: UserStatus;
  first_name: string;
  last_name: string;
}
