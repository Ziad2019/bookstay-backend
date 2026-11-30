import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, DataSource, Repository } from 'typeorm';
import { AuthRedisService } from '../../auth/services/auth-redis.service';
import { hashPassword } from '../../common/crypto/password.util';
import { maskTail } from '../../common/utils/mask.util';
import { signStorageKey } from '../../common/utils/signed-url.util';
import {
  OwnerKycRequest,
  OwnerPayoutMethod,
  OwnerProfile,
  User,
  UserStats,
} from './entities';
import {
  KycDocumentType,
  KycRequestStatus,
  UserBadge,
  UserRole,
  UserStatus,
} from './enums/user.enums';
import { CreateClientDto } from './dto/create-client.dto';
import { RegisterOwnerKycDto } from './dto/register-owner-kyc.dto';
import { CreatePayoutMethodDto } from './dto/create-payout-method.dto';
import {
  AdminFilterUsersDto,
  AdminReviewOwnerKycDto,
  AdminUpdateUserStatusDto,
} from './dto/admin-users.dto';
import { UpdateUserProfileDto } from './dto/update-user-profile.dto';

/** Escapes LIKE wildcards so user input is matched literally. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function getPgErrorCode(err: unknown): string | undefined {
  const e = err as { driverError?: { code?: string }; code?: string };
  return e?.driverError?.code ?? e?.code;
}

export interface SignedKycRequestView {
  id: string;
  reference_code: string;
  owner_id: string;
  document_type: KycDocumentType;
  id_front_url: string | null;
  id_back_url: string | null;
  selfie_url: string | null;
  tax_document_url: string | null;
  status: KycRequestStatus;
  admin_notes: string | null;
  reviewed_by_id: string | null;
  reviewed_at: Date | null;
  terms_accepted_at: Date;
  created_at: Date;
  updated_at: Date;
  owner?: User;
}

/**
 * Replaces private object-storage keys with short-lived signed URLs so raw keys
 * are never leaked in API responses.
 */
function toSignedKycView(req: OwnerKycRequest): SignedKycRequestView {
  return {
    id: req.id,
    reference_code: req.reference_code,
    owner_id: req.owner_id,
    document_type: req.document_type,
    id_front_url: signStorageKey(req.id_front_key),
    id_back_url: signStorageKey(req.id_back_key),
    selfie_url: signStorageKey(req.selfie_key),
    tax_document_url: signStorageKey(req.tax_document_key),
    status: req.status,
    admin_notes: req.admin_notes,
    reviewed_by_id: req.reviewed_by_id,
    reviewed_at: req.reviewed_at,
    terms_accepted_at: req.terms_accepted_at,
    created_at: req.created_at,
    updated_at: req.updated_at,
    ...(req.owner ? { owner: req.owner } : {}),
  };
}

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(OwnerProfile)
    private readonly ownerProfileRepo: Repository<OwnerProfile>,
    @InjectRepository(UserStats)
    private readonly statsRepo: Repository<UserStats>,
    @InjectRepository(OwnerKycRequest)
    private readonly kycRepo: Repository<OwnerKycRequest>,
    @InjectRepository(OwnerPayoutMethod)
    private readonly payoutRepo: Repository<OwnerPayoutMethod>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly authRedis?: AuthRedisService,
  ) {}

  /**
   * Registers a new Client account (SRS AUTH-01).
   * Public registration always hard-codes role = CLIENT and status = ACTIVE.
   */
  async createClient(dto: CreateClientDto): Promise<User> {
    const email = dto.email.trim().toLowerCase();
    const phone = dto.phone.replace(/\s+/g, '');
    await this.ensureUniqueEmailAndPhone(email, phone);

    const password_hash = await hashPassword(dto.password);

    try {
      return await this.dataSource.transaction(async (manager) => {
        const user = manager.create(User, {
          role: UserRole.CLIENT,
          status: UserStatus.ACTIVE,
          badge: UserBadge.NONE,
          first_name: dto.first_name.trim(),
          last_name: dto.last_name.trim(),
          email,
          phone,
          password_hash,
          preferred_lang: dto.preferred_lang ?? 'ar',
          preferred_currency: dto.preferred_currency ?? 'EGP',
          terms_accepted_at: new Date(),
        });
        const saved = await manager.save(User, user);
        await manager.save(UserStats, manager.create(UserStats, { user_id: saved.id }));
        return saved;
      });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new ConflictException(
          'An account with this email or mobile phone number already exists',
        );
      }
      throw err;
    }
  }

  /**
   * Registers a new Owner via the 4-Step KYC Wizard inside a database transaction
   * (SRS AUTH-05, AUTH-06, AUTH-07).
   * - Creates `users` (role=OWNER, status=PENDING_REVIEW)
   * - Creates `owner_profiles` (encrypted BYTEA national_id + masked + NULL response metrics)
   * - Creates `user_stats`
   * - Creates `owner_kyc_requests` (DB sequence generates `reference_code`)
   * - Creates `owner_payout_methods` (encrypted BYTEA identifiers + at most one default)
   */
  async registerOwnerWithKyc(dto: RegisterOwnerKycDto): Promise<{
    user: User;
    kyc_request_code: string;
    kyc_status: KycRequestStatus;
  }> {
    const email = dto.email.trim().toLowerCase();
    const phone = dto.phone.replace(/\s+/g, '');
    await this.ensureUniqueEmailAndPhone(email, phone);

    const explicitDefaults = dto.payout_methods.filter((pm) => pm.is_default === true);
    if (explicitDefaults.length > 1) {
      throw new BadRequestException(
        'Only one payout method may be marked as default',
      );
    }

    const password_hash = await hashPassword(dto.password);
    const now = new Date();

    try {
      return await this.dataSource.transaction(async (manager) => {
        // 1. Core user identity (pending_review until KYC is approved)
        const owner = manager.create(User, {
          role: UserRole.OWNER,
          status: UserStatus.PENDING_REVIEW,
          badge: UserBadge.NONE,
          first_name: dto.first_name.trim(),
          last_name: dto.last_name.trim(),
          email,
          phone,
          backup_phone: dto.backup_phone?.replace(/\s+/g, '') || null,
          password_hash,
          preferred_lang: dto.preferred_lang ?? 'ar',
          preferred_currency: dto.preferred_currency ?? 'EGP',
          terms_accepted_at: now,
        });
        const savedOwner = await manager.save(User, owner);

        // 2. Owner profile (encrypted national ID + address; response metrics stay NULL)
        const cleanId = dto.national_id_number.trim();
        const profile = manager.create(OwnerProfile, {
          user_id: savedOwner.id,
          governorate: dto.governorate.trim(),
          city: dto.city.trim(),
          detailed_address: dto.detailed_address.trim(),
          national_id_type: dto.national_id_type,
          national_id_enc: cleanId,
          national_id_masked: maskTail(cleanId),
          tax_number: dto.tax_number?.trim() || null,
          response_rate_pct: null,
          response_time_mins: null,
        });
        await manager.save(OwnerProfile, profile);

        // 3. Denormalized stats row
        await manager.save(
          UserStats,
          manager.create(UserStats, { user_id: savedOwner.id }),
        );

        // 4. KYC request — reference_code is generated by DB sequence `kyc_reference_seq`
        const kycRequest = manager.create(OwnerKycRequest, {
          owner_id: savedOwner.id,
          document_type: dto.national_id_type,
          id_front_key: dto.id_front_key.trim(),
          id_back_key:
            dto.national_id_type === KycDocumentType.PASSPORT
              ? null
              : dto.id_back_key?.trim() || null,
          selfie_key: dto.selfie_key.trim(),
          tax_document_key: dto.tax_document_key?.trim() || null,
          status: KycRequestStatus.PENDING_REVIEW,
          terms_accepted_at: now,
        });
        const savedKyc = await manager.save(OwnerKycRequest, kycRequest);
        const reloadedKyc = await manager.findOneByOrFail(OwnerKycRequest, {
          id: savedKyc.id,
        });

        // 5. Payout methods (at most one default)
        const hasExplicitDefault = explicitDefaults.length === 1;
        const payoutEntities = dto.payout_methods.map((pm, idx) => {
          const cleanAccount = pm.account_identifier.trim();
          const cleanIban = pm.iban ? pm.iban.toUpperCase().trim() : null;
          return manager.create(OwnerPayoutMethod, {
            owner_id: savedOwner.id,
            method_type: pm.method_type,
            bank_name: pm.bank_name?.trim() || null,
            account_holder_name: pm.account_holder_name?.trim() || null,
            account_identifier_enc: cleanAccount,
            account_identifier_masked: maskTail(cleanAccount),
            iban_enc: cleanIban,
            iban_masked: cleanIban ? maskTail(cleanIban) : null,
            is_default: hasExplicitDefault ? pm.is_default === true : idx === 0,
          });
        });
        await manager.save(OwnerPayoutMethod, payoutEntities);

        return {
          user: savedOwner,
          kyc_request_code: reloadedKyc.reference_code,
          kyc_status: reloadedKyc.status,
        };
      });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new ConflictException(
          'An account with this email or mobile phone number already exists, or a conflicting unique constraint was violated',
        );
      }
      throw err;
    }
  }

  /**
   * Used by AuthModule during login to retrieve User including password_hash
   * and two_factor_secret_enc. Excludes soft-deleted users automatically.
   */
  async findByEmailOrPhoneForAuth(identifier: string): Promise<User | null> {
    const cleanEmail = identifier.trim().toLowerCase();
    const cleanPhone = identifier.replace(/\s+/g, '');
    return this.userRepo
      .createQueryBuilder('user')
      .addSelect('user.password_hash')
      .addSelect('user.two_factor_secret_enc')
      .where('user.email = :cleanEmail OR user.phone = :cleanPhone', {
        cleanEmail,
        cleanPhone,
      })
      .getOne();
  }

  /**
   * Retrieves the authenticated user's profile joined with owner_profile, stats,
   * masked payout methods, and KYC requests (with short-lived signed URLs).
   */
  async getMyProfile(userId: string) {
    if (!userId) throw new UnauthorizedException('Authentication required');
    const user = await this.userRepo.findOne({
      where: { id: userId },
      relations: {
        owner_profile: true,
        stats: true,
        payout_methods: true,
        kyc_requests: true,
      },
    });
    if (!user) throw new NotFoundException('User not found');

    return {
      ...user,
      kyc_requests: (user.kyc_requests ?? []).map(toSignedKycView),
    };
  }

  async updateProfile(userId: string, dto: UpdateUserProfileDto) {
    if (!userId) throw new UnauthorizedException('Authentication required');

    const user = await this.userRepo.findOne({
      where: { id: userId },
      relations: { owner_profile: true },
    });
    if (!user) throw new NotFoundException('User not found');

    const hasOwnerFields =
      dto.governorate !== undefined ||
      dto.city !== undefined ||
      dto.detailed_address !== undefined;

    if (hasOwnerFields && user.role !== UserRole.OWNER) {
      throw new BadRequestException(
        'Address profile fields (governorate, city, detailed_address) are only valid for owner accounts',
      );
    }

    await this.dataSource.transaction(async (manager) => {
      if (dto.first_name !== undefined) user.first_name = dto.first_name.trim();
      if (dto.last_name !== undefined) user.last_name = dto.last_name.trim();
      if (dto.backup_phone !== undefined) {
        user.backup_phone = dto.backup_phone.replace(/\s+/g, '') || null;
      }
      if (dto.preferred_lang !== undefined) {
        user.preferred_lang = dto.preferred_lang;
      }
      if (dto.preferred_currency !== undefined) {
        user.preferred_currency = dto.preferred_currency;
      }
      if (dto.two_factor_enabled !== undefined) {
        user.two_factor_enabled = dto.two_factor_enabled;
      }
      await manager.save(User, user);

      if (hasOwnerFields && user.role === UserRole.OWNER) {
        let profile = await manager.findOneBy(OwnerProfile, { user_id: userId });
        if (!profile) {
          profile = manager.create(OwnerProfile, { user_id: userId });
        }
        if (dto.governorate !== undefined) {
          profile.governorate = dto.governorate.trim();
        }
        if (dto.city !== undefined) {
          profile.city = dto.city.trim();
        }
        if (dto.detailed_address !== undefined) {
          profile.detailed_address = dto.detailed_address.trim();
        }
        await manager.save(OwnerProfile, profile);
      }
    });

    return this.getMyProfile(userId);
  }

  /**
   * Soft-deletes a user account (sets deleted_at; never hard-deletes).
   */
  async softDeleteUser(userId: string): Promise<{ deleted: true }> {
    if (!userId) throw new UnauthorizedException('Authentication required');
    const result = await this.userRepo.softDelete(userId);
    if (!result.affected) {
      throw new NotFoundException('User not found');
    }
    await this.authRedis?.revokeAllForUser(userId);
    return { deleted: true };
  }

  /**
   * Atomically increments denormalized user stats counters.
   */
  async incrementUserStats(
    userId: string,
    delta: { bookings_count?: number; total_spent_minor?: number },
  ): Promise<void> {
    if (delta.bookings_count) {
      await this.statsRepo.increment(
        { user_id: userId },
        'bookings_count',
        delta.bookings_count,
      );
    }
    if (delta.total_spent_minor) {
      await this.statsRepo.increment(
        { user_id: userId },
        'total_spent_minor',
        delta.total_spent_minor,
      );
    }
  }

  async addPayoutMethod(
    ownerId: string,
    dto: CreatePayoutMethodDto,
  ): Promise<OwnerPayoutMethod> {
    const user = await this.userRepo.findOneBy({ id: ownerId });
    if (!user) throw new NotFoundException('User not found');
    if (user.role !== UserRole.OWNER) {
      throw new BadRequestException(
        'Only property owners can configure payout methods',
      );
    }

    try {
      return await this.dataSource.transaction(async (manager) => {
        const existingCount = await manager.count(OwnerPayoutMethod, {
          where: { owner_id: ownerId },
        });
        const shouldBeDefault = dto.is_default === true || existingCount === 0;

        if (shouldBeDefault) {
          await manager.update(
            OwnerPayoutMethod,
            { owner_id: ownerId, is_default: true },
            { is_default: false },
          );
        }

        const cleanAccount = dto.account_identifier.trim();
        const cleanIban = dto.iban ? dto.iban.toUpperCase().trim() : null;

        const method = manager.create(OwnerPayoutMethod, {
          owner_id: ownerId,
          method_type: dto.method_type,
          bank_name: dto.bank_name?.trim() || null,
          account_holder_name: dto.account_holder_name?.trim() || null,
          account_identifier_enc: cleanAccount,
          account_identifier_masked: maskTail(cleanAccount),
          iban_enc: cleanIban,
          iban_masked: cleanIban ? maskTail(cleanIban) : null,
          is_default: shouldBeDefault,
        });

        return manager.save(OwnerPayoutMethod, method);
      });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new ConflictException(
          'A default payout method conflict occurred; please retry',
        );
      }
      throw err;
    }
  }

  /**
   * Atomically switches the owner's default payout method inside a transaction:
   * unsets the current default first, then sets the new one.
   */
  async setDefaultPayoutMethod(
    ownerId: string,
    methodId: string,
  ): Promise<OwnerPayoutMethod> {
    try {
      return await this.dataSource.transaction(async (manager) => {
        const target = await manager.findOne(OwnerPayoutMethod, {
          where: { id: methodId, owner_id: ownerId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!target) {
          throw new NotFoundException('Payout method not found');
        }
        if (target.is_default) {
          return target;
        }

        await manager.update(
          OwnerPayoutMethod,
          { owner_id: ownerId, is_default: true },
          { is_default: false },
        );
        target.is_default = true;
        return manager.save(OwnerPayoutMethod, target);
      });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new ConflictException(
          'A default payout method conflict occurred; please retry',
        );
      }
      throw err;
    }
  }

  async removePayoutMethod(ownerId: string, methodId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const methods = await manager.find(OwnerPayoutMethod, {
        where: { owner_id: ownerId },
        order: { created_at: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      });
      const target = methods.find((m) => m.id === methodId);
      if (!target) throw new NotFoundException('Payout method not found');
      if (methods.length <= 1) {
        throw new BadRequestException(
          'Cannot delete your only payout method; at least one active payout method is required',
        );
      }

      await manager.delete(OwnerPayoutMethod, { id: methodId });

      // Keep the invariant "an owner always has a default method".
      if (target.is_default) {
        const next = methods.find((m) => m.id !== methodId);
        if (next) {
          await manager.update(OwnerPayoutMethod, next.id, {
            is_default: true,
          });
        }
      }
    });
  }

  /**
   * Returns public Host Card data shown on Client Property Detail screen.
   * Joins `owner_profile` and `stats`; response_rate_pct is NULL if no data yet.
   */
  async getPublicHostCard(ownerId: string) {
    const owner = await this.userRepo.findOne({
      where: { id: ownerId, role: UserRole.OWNER, status: UserStatus.ACTIVE },
      relations: { owner_profile: true, stats: true },
    });
    if (!owner) throw new NotFoundException('Host not found');

    return {
      id: owner.id,
      display_name: owner.full_name,
      joined_year: owner.created_at.getFullYear(),
      is_verified_host: owner.badge === UserBadge.VERIFIED,
      response_rate_pct: owner.owner_profile?.response_rate_pct ?? null,
      response_time_mins: owner.owner_profile?.response_time_mins ?? null,
      avg_rating: owner.stats?.avg_rating ?? null,
      reviews_count: owner.stats?.reviews_count ?? 0,
    };
  }

  // --------------------------------------------------------------------------
  // ADMIN PANEL METHODS
  // --------------------------------------------------------------------------

  async findAllUsersForAdmin(dto: AdminFilterUsersDto) {
    const roleFilter = dto.role || UserRole.CLIENT;
    const page = dto.page || 1;
    const limit = dto.limit || 10;

    const qb = this.userRepo
      .createQueryBuilder('u')
      .leftJoinAndSelect('u.owner_profile', 'owner_profile')
      .leftJoinAndSelect('u.stats', 'stats')
      .where('u.role = :roleFilter', { roleFilter });

    if (dto.status) {
      qb.andWhere('u.status = :status', { status: dto.status });
    }
    if (dto.badge) {
      qb.andWhere('u.badge = :badge', { badge: dto.badge });
    }
    if (dto.city) {
      qb.andWhere('owner_profile.city = :city', { city: dto.city });
    }
    if (dto.search) {
      const q = `%${escapeLike(dto.search.trim())}%`;
      qb.andWhere(
        new Brackets((b) => {
          b.where("CONCAT(u.first_name, ' ', u.last_name) ILIKE :q", { q })
            .orWhere('u.email::text ILIKE :q', { q })
            .orWhere('u.phone ILIKE :q', { q });
        }),
      );
    }

    switch (dto.sort_by) {
      case 'total_spent':
        qb.orderBy('stats.total_spent_minor', 'DESC', 'NULLS LAST');
        break;
      case 'bookings_count':
        qb.orderBy('stats.bookings_count', 'DESC', 'NULLS LAST');
        break;
      case 'rating':
        qb.orderBy('stats.avg_rating', 'DESC', 'NULLS LAST');
        break;
      default:
        qb.orderBy('u.created_at', 'DESC');
    }

    const [items, total] = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    const [totalRoleUsers, activeCount, suspendedCount, newThisMonth] =
      await Promise.all([
        this.userRepo.count({ where: { role: roleFilter } }),
        this.userRepo.count({
          where: { role: roleFilter, status: UserStatus.ACTIVE },
        }),
        this.userRepo.count({
          where: { role: roleFilter, status: UserStatus.SUSPENDED },
        }),
        this.userRepo
          .createQueryBuilder('u')
          .where('u.role = :roleFilter AND u.created_at >= :startOfMonth', {
            roleFilter,
            startOfMonth,
          })
          .getCount(),
      ]);

    return {
      kpis: {
        total_users: totalRoleUsers,
        active_users: activeCount,
        suspended_users: suspendedCount,
        new_this_month: newThisMonth,
      },
      pagination: {
        total,
        page,
        limit,
        total_pages: Math.ceil(total / limit),
      },
      items,
    };
  }

  async updateUserStatusByAdmin(
    userId: string,
    dto: AdminUpdateUserStatusDto,
  ): Promise<User> {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    if (dto.status) user.status = dto.status;
    if (dto.badge) user.badge = dto.badge;

    const saved = await this.userRepo.save(user);
    if (
      dto.status === UserStatus.SUSPENDED ||
      dto.status === UserStatus.REJECTED ||
      dto.status === UserStatus.INACTIVE
    ) {
      await this.authRedis?.revokeAllForUser(userId);
    }
    return saved;
  }

  async listOwnerKycRequestsForAdmin(
    status?: KycRequestStatus,
    search?: string,
  ) {
    const qb = this.kycRepo
      .createQueryBuilder('req')
      .leftJoinAndSelect('req.owner', 'owner')
      .leftJoinAndSelect('owner.owner_profile', 'owner_profile')
      .leftJoinAndSelect('owner.payout_methods', 'payout_methods')
      .orderBy('req.created_at', 'DESC');

    if (status) {
      qb.andWhere('req.status = :status', { status });
    }
    if (search) {
      const q = `%${escapeLike(search.trim())}%`;
      qb.andWhere(
        new Brackets((b) => {
          b.where('req.reference_code ILIKE :q', { q })
            .orWhere("CONCAT(owner.first_name, ' ', owner.last_name) ILIKE :q", {
              q,
            })
            .orWhere('owner.phone ILIKE :q', { q })
            .orWhere('owner.email::text ILIKE :q', { q });
        }),
      );
    }

    const [
      items,
      allCount,
      newCount,
      underReviewCount,
      needsDocsCount,
      approvedCount,
    ] = await Promise.all([
      qb.getMany(),
      this.kycRepo.count(),
      this.kycRepo.count({
        where: { status: KycRequestStatus.PENDING_REVIEW },
      }),
      this.kycRepo.count({ where: { status: KycRequestStatus.UNDER_REVIEW } }),
      this.kycRepo.count({
        where: { status: KycRequestStatus.NEEDS_DOCUMENTS },
      }),
      this.kycRepo.count({ where: { status: KycRequestStatus.APPROVED } }),
    ]);

    return {
      counters: {
        all: allCount,
        pending_review: newCount,
        under_review: underReviewCount,
        needs_documents: needsDocsCount,
        approved: approvedCount,
      },
      items: items.map(toSignedKycView),
    };
  }

  async reviewOwnerKycRequest(
    adminId: string,
    requestId: string,
    dto: AdminReviewOwnerKycDto,
  ): Promise<SignedKycRequestView> {
    const reviewed = await this.dataSource.transaction(async (manager) => {
      const kycReq = await manager.findOne(OwnerKycRequest, {
        where: { id: requestId },
        relations: { owner: true },
        lock: { mode: 'pessimistic_write', tables: ['owner_kyc_requests'] },
      });
      if (!kycReq) throw new NotFoundException('KYC request not found');

      if (
        kycReq.status === KycRequestStatus.APPROVED ||
        kycReq.status === KycRequestStatus.REJECTED
      ) {
        throw new BadRequestException(
          `This KYC request is already ${kycReq.status} and can no longer be reviewed`,
        );
      }
      if (kycReq.owner.role !== UserRole.OWNER) {
        throw new BadRequestException('KYC requests apply to owners only');
      }

      const now = new Date();
      kycReq.status = dto.status;
      kycReq.admin_notes = dto.admin_notes?.trim() || null;
      kycReq.reviewed_by_id = adminId;
      kycReq.reviewed_at = now;
      await manager.save(OwnerKycRequest, kycReq);

      if (dto.status === KycRequestStatus.APPROVED) {
        await manager.update(User, kycReq.owner_id, {
          status: UserStatus.ACTIVE,
          badge: UserBadge.VERIFIED,
        });
        await manager.update(
          OwnerProfile,
          { user_id: kycReq.owner_id },
          { kyc_verified_at: now },
        );
      } else if (dto.status === KycRequestStatus.REJECTED) {
        await manager.update(User, kycReq.owner_id, {
          status: UserStatus.REJECTED,
        });
      } else {
        await manager.update(User, kycReq.owner_id, {
          status: UserStatus.PENDING_REVIEW,
        });
      }

      return kycReq;
    });

    return toSignedKycView(reviewed);
  }

  private async ensureUniqueEmailAndPhone(email: string, phone?: string | null) {
    const where: Array<Record<string, string>> = [{ email }];
    if (phone) where.push({ phone });
    const existing = await this.userRepo.findOne({ where });
    if (existing) {
      throw new ConflictException(
        'An account with this email or mobile phone number already exists',
      );
    }
  }
}
