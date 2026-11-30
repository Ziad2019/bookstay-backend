export enum UserRole {
  CLIENT = 'client',
  OWNER = 'owner',
  PROPERTY_MANAGER = 'property_manager',
  ADMIN = 'admin',
}

export enum UserStatus {
  PENDING_REVIEW = 'pending_review',
  ACTIVE = 'active',
  INACTIVE = 'inactive',
  SUSPENDED = 'suspended',
  REJECTED = 'rejected',
}

export enum UserBadge {
  NONE = 'none',
  VERIFIED = 'verified',
  VIP = 'vip',
}

export enum KycDocumentType {
  NATIONAL_ID = 'national_id',
  PASSPORT = 'passport',
}

export enum KycRequestStatus {
  PENDING_REVIEW = 'pending_review',
  UNDER_REVIEW = 'under_review',
  NEEDS_DOCUMENTS = 'needs_documents',
  APPROVED = 'approved',
  REJECTED = 'rejected',
}

export enum PayoutMethodType {
  BANK_ACCOUNT = 'bank_account',
  INSTAPAY = 'instapay',
  VODAFONE_CASH = 'vodafone_cash',
}

/** Statuses that count as an "open" KYC request (one per owner, enforced by a partial unique index). */
export const OPEN_KYC_STATUSES = [
  KycRequestStatus.PENDING_REVIEW,
  KycRequestStatus.UNDER_REVIEW,
  KycRequestStatus.NEEDS_DOCUMENTS,
] as const;
