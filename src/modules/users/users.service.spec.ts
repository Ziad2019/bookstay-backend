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
import { User } from './entities/user.entity';
import { OwnerKycRequest } from './entities/owner-kyc-request.entity';
import { OwnerPayoutMethod } from './entities/owner-payout-method.entity';
import {
  KycRequestStatus,
  UserBadge,
  UserRole,
  UserStatus,
} from './enums/user.enums';

describe('UsersService', () => {
  let service: UsersService;
  const userRepo = { findOne: vi.fn() };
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

  it('host card: only KYC-verified badge counts as verified', async () => {
    userRepo.findOne.mockResolvedValue({
      id: '1',
      first_name: 'A',
      last_name: 'B',
      created_at: new Date('2025-01-01'),
      badge: UserBadge.NONE,
      status: UserStatus.ACTIVE,
      response_rate: 90,
      response_time_mins: 10,
      avg_rating: null,
    });
    const card = await service.getPublicHostCard('1');
    expect(card.is_verified_host).toBe(false);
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

  it('KYC review: approval activates and verifies the owner', async () => {
    manager.findOne.mockResolvedValue({
      status: KycRequestStatus.PENDING_REVIEW,
      owner_id: 'o1',
      owner: { role: UserRole.OWNER },
    });
    await service.reviewOwnerKycRequest('admin', 'req', {
      status: KycRequestStatus.APPROVED,
    });
    expect(manager.update).toHaveBeenCalledWith(User, 'o1', {
      status: UserStatus.ACTIVE,
      badge: UserBadge.VERIFIED,
    });
  });
});
