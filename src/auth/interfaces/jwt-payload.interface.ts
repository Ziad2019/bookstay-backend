// Path: src/auth/interfaces/jwt-payload.interface.ts

import { UserRole, UserStatus } from "../../modules/users/enums/user.enums";


export interface JwtPayload {
  sub: string; // User UUID
  email: string;
  phone: string;
  role: UserRole;
  status: UserStatus;
  token_type: 'access' | 'refresh' | '2fa_temp';
  iat?: number;
  exp?: number;
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  phone: string;
  role: UserRole;
  status: UserStatus;
  first_name: string;
  last_name: string;
}