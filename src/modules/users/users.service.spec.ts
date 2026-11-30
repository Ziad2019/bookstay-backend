import 'reflect-metadata';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { UsersService } from './users.service';
import {
  OwnerKycRequest,
  OwnerPayoutMethod,
  OwnerProfile,
  User,
  UserStats,
} from './entities';
import {
  KycRequestStatus,
  UserBadge,
  UserRole,
  UserStatus,
} from './enums/user.enums';

describe('UsersService', () => {
  let service: UsersService;
  const userRepo = { findOne: vi.fn(), findOneBy: vi.fn(), softDelete: vi.fn() };
  const manager = { findOne: vi.fn(), update: vi.fn(), save: vi.fn() };
  const dataSource = {
    transaction: vi.fn((cb: (m: typeof manager) => unknown) => cb(manager)),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: getRepositoryToken(User), useValue: userRepo },
        { provide: getRepositoryToken(OwnerProfile), useValue: {} },
        { provide: getRepositoryToken(UserStats), useValue: {} },
        { provide: getRepositoryToken(OwnerKycRequest), useValue: {} },
        { provide: getRepositoryToken(OwnerPayoutMethod), useValue: {} },
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();
    service = module.get(UsersService);
  });

  it('refuses to load a profile without a user id (no "first user" leak)', async () => {
    await expect(service.getMyProfile(undefined as any)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(userRepo.findOne).not.toHaveBeenCalled();
  });

  it('throws NotFound for an unknown profile', async () => {
    userRepo.findOne.mockResolvedValue(null);
    await expect(service.getMyProfile('x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('host card: only KYC-verified badge counts as verified and response_rate_pct is nullable', async () => {
    userRepo.findOne.mockResolvedValue({
      id: '1',
      first_name: 'A',
      last_name: 'B',
      full_name: 'A B',
      created_at: new Date('2025-01-01'),
      badge: UserBadge.NONE,
      status: UserStatus.ACTIVE,
      owner_profile: { response_rate_pct: null, response_time_mins: null },
      stats: { avg_rating: null, reviews_count: 0 },
    });
    const card = await service.getPublicHostCard('1');
    expect(card.is_verified_host).toBe(false);
    expect(card.response_rate_pct).toBeNull();
  });

  it('KYC review: a finalised request cannot be re-reviewed', async () => {
    manager.findOne.mockResolvedValue({
      status: KycRequestStatus.REJECTED,
      owner: { role: UserRole.OWNER },
    });
    await expect(
      service.reviewOwnerKycRequest('admin', 'req', {
        status: KycRequestStatus.APPROVED,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(manager.update).not.toHaveBeenCalled();
  });

  it('KYC review: approval activates, verifies owner, and sets kyc_verified_at', async () => {
    manager.findOne.mockResolvedValue({
      id: 'req',
      reference_code: 'REQ-000001',
      status: KycRequestStatus.PENDING_REVIEW,
      owner_id: 'o1',
      owner: { role: UserRole.OWNER },
      id_front_key: 'k/front',
      id_back_key: 'k/back',
      selfie_key: 'k/selfie',
      tax_document_key: null,
      terms_accepted_at: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    const res = await service.reviewOwnerKycRequest('admin', 'req', {
      status: KycRequestStatus.APPROVED,
    });
    expect(manager.update).toHaveBeenCalledWith(User, 'o1', {
      status: UserStatus.ACTIVE,
      badge: UserBadge.VERIFIED,
    });
    expect(manager.update).toHaveBeenCalledWith(
      OwnerProfile,
      { user_id: 'o1' },
      expect.objectContaining({ kyc_verified_at: expect.any(Date) }),
    );
    // Signed URLs returned, never raw storage keys
    expect(res.id_front_url).toContain('sig=');
    expect('id_front_key' in res).toBe(false);
  });
});
