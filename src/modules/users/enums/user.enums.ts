// Path: src/users/enums/user.enums.ts

export enum UserRole {
  CLIENT = 'client',
  OWNER = 'owner',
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
  VERIFIED = 'verified', // "Verified" badge in Admin Users & Client Host Card
  VIP = 'vip',           // "Featured" badge in Admin Users table
}

export enum KycDocumentType {
  NATIONAL_ID = 'national_id', // National ID card (14 digits)
  PASSPORT = 'passport',       // Passport
}

export enum KycRequestStatus {
  PENDING_REVIEW = 'pending_review',   // New - awaiting review
  UNDER_REVIEW = 'under_review',       // Under review
  NEEDS_DOCUMENTS = 'needs_documents', // Needs additional documents
  APPROVED = 'approved',               // Approved
  REJECTED = 'rejected',               // Rejected
}

export enum PayoutMethodType {
  BANK_ACCOUNT = 'bank_account',   // Bank account
  INSTAPAY = 'instapay',           // InstaPay
  VODAFONE_CASH = 'vodafone_cash', // Vodafone Cash
}