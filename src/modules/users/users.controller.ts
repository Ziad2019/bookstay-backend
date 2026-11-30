import {
  Body,
  ClassSerializerInterceptor,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, Public, Roles } from '../../auth/decorators/auth.decorators';
import { JwtAuthGuard, RolesGuard } from '../../auth/guards/auth.guards';
import { RateLimit, RateLimitGuard } from '../../auth/guards/rate-limit.guard';
import type { AuthenticatedUser } from '../../auth/interfaces/jwt-payload.interface';
import { UsersService } from './users.service';
import { CreateClientDto } from './dto/create-client.dto';
import { RegisterOwnerKycDto } from './dto/register-owner-kyc.dto';
import {
  AdminFilterUsersDto,
  AdminReviewOwnerKycDto,
  AdminUpdateUserStatusDto,
} from './dto/admin-users.dto';
import { KycRequestStatus, UserRole } from './enums/user.enums';
import { UpdateUserProfileDto } from './dto/update-user-profile.dto';
import { CreatePayoutMethodDto } from './dto/create-payout-method.dto';

@ApiTags('Users & Admin')
@UseInterceptors(ClassSerializerInterceptor)
@Controller('api/v1')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  // --- Public Onboarding & Host Profile Endpoints ---

  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60, 'users:register:client')
  @Post('users/register/client')
  @ApiOperation({ summary: 'Register a new client account' })
  @ApiResponse({ status: 201, description: 'Client registered successfully' })
  @ApiResponse({ status: 400, description: 'Validation error' })
  @ApiResponse({ status: 409, description: 'Email or phone already exists' })
  @ApiResponse({ status: 429, description: 'Rate limit exceeded' })
  async registerClient(@Body() dto: CreateClientDto) {
    return this.usersService.createClient(dto);
  }

  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60, 'users:register:owner')
  @Post('users/register/owner-kyc')
  @ApiOperation({
    summary:
      'Register a new property owner with KYC documents and payout methods',
  })
  @ApiResponse({
    status: 201,
    description: 'Owner account (pending_review) and KYC request created',
  })
  @ApiResponse({ status: 400, description: 'Validation error' })
  @ApiResponse({ status: 409, description: 'Email or phone already exists' })
  async registerOwnerKyc(@Body() dto: RegisterOwnerKycDto) {
    return this.usersService.registerOwnerWithKyc(dto);
  }

  @Public()
  @Get('users/hosts/:ownerId')
  @ApiOperation({ summary: 'Get public host profile card by owner UUID' })
  @ApiParam({ name: 'ownerId', description: 'Owner UUID', format: 'uuid' })
  @ApiResponse({ status: 200, description: 'Public host profile card' })
  @ApiResponse({ status: 404, description: 'Owner not found' })
  async getPublicHostCard(@Param('ownerId', ParseUUIDPipe) ownerId: string) {
    return this.usersService.getPublicHostCard(ownerId);
  }

  // --- Authenticated Profile & Owner Payout Endpoints ---

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Get('users/me')
  @ApiOperation({ summary: 'Get current user profile' })
  @ApiResponse({ status: 200, description: 'User profile returned' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async getMyProfile(@CurrentUser() user: AuthenticatedUser) {
    return this.usersService.getMyProfile(user.id);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Patch('users/me')
  @ApiOperation({ summary: 'Update current user profile' })
  @ApiResponse({ status: 200, description: 'Profile updated successfully' })
  @ApiResponse({ status: 400, description: 'Validation error' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async updateMyProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateUserProfileDto,
  ) {
    return this.usersService.updateProfile(user.id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Delete('users/me')
  @ApiOperation({ summary: 'Soft-delete current user account' })
  @ApiResponse({ status: 200, description: 'Account soft-deleted' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async deleteMyAccount(@CurrentUser() user: AuthenticatedUser) {
    return this.usersService.softDeleteUser(user.id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER)
  @ApiBearerAuth('JWT-auth')
  @Post('users/me/payout-methods')
  @ApiOperation({ summary: 'Add a payout method for the authenticated owner' })
  @ApiResponse({ status: 201, description: 'Payout method added' })
  @ApiResponse({ status: 400, description: 'Validation error' })
  @ApiResponse({ status: 409, description: 'Default payout method conflict' })
  async addPayoutMethod(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePayoutMethodDto,
  ) {
    return this.usersService.addPayoutMethod(user.id, dto);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER)
  @ApiBearerAuth('JWT-auth')
  @Patch('users/me/payout-methods/:methodId/default')
  @ApiOperation({
    summary: 'Atomically set a payout method as the owner default',
  })
  @ApiParam({
    name: 'methodId',
    description: 'Payout method UUID',
    format: 'uuid',
  })
  @ApiResponse({ status: 200, description: 'Default payout method updated' })
  @ApiResponse({ status: 404, description: 'Payout method not found' })
  @ApiResponse({ status: 409, description: 'Default payout method conflict' })
  async setDefaultPayoutMethod(
    @CurrentUser() user: AuthenticatedUser,
    @Param('methodId', ParseUUIDPipe) methodId: string,
  ) {
    return this.usersService.setDefaultPayoutMethod(user.id, methodId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER)
  @ApiBearerAuth('JWT-auth')
  @Delete('users/me/payout-methods/:methodId')
  @ApiOperation({ summary: 'Remove a payout method by UUID' })
  @ApiParam({
    name: 'methodId',
    description: 'Payout method UUID',
    format: 'uuid',
  })
  @ApiResponse({ status: 200, description: 'Payout method deleted' })
  @ApiResponse({ status: 404, description: 'Payout method not found' })
  async removePayoutMethod(
    @CurrentUser() user: AuthenticatedUser,
    @Param('methodId', ParseUUIDPipe) methodId: string,
  ) {
    await this.usersService.removePayoutMethod(user.id, methodId);
    return { deleted: true };
  }

  // --- Admin Panel Endpoints (Tenants/Owners CRM & Owner KYC Queue) ---

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth('JWT-auth')
  @Get('admin/users')
  @ApiOperation({ summary: 'List and filter users for admin panel' })
  @ApiResponse({ status: 200, description: 'Paginated list of users' })
  async listUsersForAdmin(@Query() query: AdminFilterUsersDto) {
    return this.usersService.findAllUsersForAdmin(query);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth('JWT-auth')
  @Patch('admin/users/:userId/status')
  @ApiOperation({ summary: 'Update user status or badge (Admin)' })
  @ApiParam({ name: 'userId', description: 'Target user UUID', format: 'uuid' })
  @ApiResponse({ status: 200, description: 'User status/badge updated' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async updateUserStatusByAdmin(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: AdminUpdateUserStatusDto,
  ) {
    return this.usersService.updateUserStatusByAdmin(userId, dto);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth('JWT-auth')
  @Get('admin/owner-requests')
  @ApiOperation({ summary: 'List owner KYC requests for admin queue' })
  @ApiQuery({ name: 'status', required: false, enum: KycRequestStatus })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiResponse({ status: 200, description: 'List of owner KYC requests' })
  async listOwnerKycRequests(
    @Query('status') status?: KycRequestStatus,
    @Query('search') search?: string,
  ) {
    return this.usersService.listOwnerKycRequestsForAdmin(status, search);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth('JWT-auth')
  @Patch('admin/owner-requests/:requestId/review')
  @ApiOperation({
    summary:
      'Approve, reject, or request documents for an owner KYC request (Admin)',
  })
  @ApiParam({
    name: 'requestId',
    description: 'KYC request UUID',
    format: 'uuid',
  })
  @ApiResponse({ status: 200, description: 'KYC request reviewed' })
  @ApiResponse({ status: 404, description: 'KYC request not found' })
  async reviewOwnerKycRequest(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() dto: AdminReviewOwnerKycDto,
  ) {
    return this.usersService.reviewOwnerKycRequest(admin.id, requestId, dto);
  }
}
