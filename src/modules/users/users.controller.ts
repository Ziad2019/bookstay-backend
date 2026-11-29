// Path: src/users/users.controller.ts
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
  Req,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { UsersService } from './users.service';
import { CreateClientDto } from './dto/create-client.dto';
import { RegisterOwnerKycDto } from './dto/register-owner-kyc.dto';
import {
  AdminFilterUsersDto,
  AdminReviewOwnerKycDto,
  AdminUpdateUserStatusDto,
} from './dto/admin-users.dto';
import { KycRequestStatus } from './enums/user.enums';
import { UpdateUserProfileDto } from './dto/update-user-profile.dto';
import { CreatePayoutMethodDto } from './dto/create-payout-method.dto';

@ApiTags('Users & Admin')
@UseInterceptors(ClassSerializerInterceptor)
@Controller('api/v1')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  // --- Public Onboarding & Host Profile Endpoints ---

  @Post('users/register/client')
  @ApiOperation({ summary: 'Register a new client account' })
  @ApiResponse({ status: 201, description: 'Client registered successfully' })
  @ApiResponse({ status: 400, description: 'Validation error' })
  @ApiResponse({ status: 409, description: 'Email or phone already exists' })
  async registerClient(@Body() dto: CreateClientDto) {
    return this.usersService.createClient(dto);
  }

  @Post('users/register/owner-kyc')
  @ApiOperation({ summary: 'Register a new property owner with KYC documents and payout methods' })
  @ApiResponse({ status: 201, description: 'Owner account and KYC request created' })
  @ApiResponse({ status: 400, description: 'Validation error' })
  @ApiResponse({ status: 409, description: 'Email or phone already exists' })
  async registerOwnerKyc(@Body() dto: RegisterOwnerKycDto) {
    return this.usersService.registerOwnerWithKyc(dto);
  }

  @Get('users/hosts/:ownerId')
  @ApiOperation({ summary: 'Get public host profile card by owner UUID' })
  @ApiParam({ name: 'ownerId', description: 'Owner UUID', format: 'uuid' })
  @ApiResponse({ status: 200, description: 'Public host profile card' })
  @ApiResponse({ status: 404, description: 'Owner not found' })
  async getPublicHostCard(@Param('ownerId', ParseUUIDPipe) ownerId: string) {
    return this.usersService.getPublicHostCard(ownerId);
  }

  // --- Authenticated Profile & Owner Payout Endpoints ---
  // Note: Attach @UseGuards(JwtAuthGuard, RolesGuard) once AuthModule is wired

  @Get('users/me')
  @ApiBearerAuth('JWT-auth')
  @ApiHeader({
    name: 'x-user-id',
    required: false,
    description: 'User UUID header for testing when JWT guard is not attached',
  })
  @ApiOperation({ summary: 'Get current user profile' })
  @ApiResponse({ status: 200, description: 'User profile returned' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async getMyProfile(@Req() req: any) {
    const userId = req.user?.id || req.headers['x-user-id'];
    return this.usersService.getMyProfile(userId);
  }

  @Patch('users/me')
  @ApiBearerAuth('JWT-auth')
  @ApiHeader({
    name: 'x-user-id',
    required: false,
    description: 'User UUID header for testing when JWT guard is not attached',
  })
  @ApiOperation({ summary: 'Update current user profile' })
  @ApiResponse({ status: 200, description: 'Profile updated successfully' })
  @ApiResponse({ status: 400, description: 'Validation error' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async updateMyProfile(@Req() req: any, @Body() dto: UpdateUserProfileDto) {
    const userId = req.user?.id || req.headers['x-user-id'];
    return this.usersService.updateProfile(userId, dto);
  }

  @Post('users/me/payout-methods')
  @ApiBearerAuth('JWT-auth')
  @ApiHeader({
    name: 'x-user-id',
    required: false,
    description: 'Owner UUID header for testing when JWT guard is not attached',
  })
  @ApiOperation({ summary: 'Add a payout method for the authenticated owner' })
  @ApiResponse({ status: 201, description: 'Payout method added' })
  @ApiResponse({ status: 400, description: 'Validation error' })
  async addPayoutMethod(@Req() req: any, @Body() dto: CreatePayoutMethodDto) {
    const ownerId = req.user?.id || req.headers['x-user-id'];
    return this.usersService.addPayoutMethod(ownerId, dto);
  }

  @Delete('users/me/payout-methods/:methodId')
  @ApiBearerAuth('JWT-auth')
  @ApiHeader({
    name: 'x-user-id',
    required: false,
    description: 'Owner UUID header for testing when JWT guard is not attached',
  })
  @ApiOperation({ summary: 'Remove a payout method by UUID' })
  @ApiParam({ name: 'methodId', description: 'Payout method UUID', format: 'uuid' })
  @ApiResponse({ status: 200, description: 'Payout method deleted' })
  @ApiResponse({ status: 404, description: 'Payout method not found' })
  async removePayoutMethod(
    @Req() req: any,
    @Param('methodId', ParseUUIDPipe) methodId: string,
  ) {
    const ownerId = req.user?.id || req.headers['x-user-id'];
    await this.usersService.removePayoutMethod(ownerId, methodId);
    return { deleted: true };
  }

  // --- Admin Panel Endpoints (Tenants/Owners CRM & Owner KYC Queue) ---

  @Get('admin/users')
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'List and filter users for admin panel' })
  @ApiResponse({ status: 200, description: 'Paginated list of users' })
  async listUsersForAdmin(@Query() query: AdminFilterUsersDto) {
    return this.usersService.findAllUsersForAdmin(query);
  }

  @Patch('admin/users/:userId/status')
  @ApiBearerAuth('JWT-auth')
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

  @Get('admin/owner-requests')
  @ApiBearerAuth('JWT-auth')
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

  @Patch('admin/owner-requests/:requestId/review')
  @ApiBearerAuth('JWT-auth')
  @ApiHeader({
    name: 'x-user-id',
    required: false,
    description: 'Admin UUID header for testing when JWT guard is not attached',
  })
  @ApiOperation({ summary: 'Approve, reject, or request documents for an owner KYC request (Admin)' })
  @ApiParam({ name: 'requestId', description: 'KYC request UUID', format: 'uuid' })
  @ApiResponse({ status: 200, description: 'KYC request reviewed' })
  @ApiResponse({ status: 404, description: 'KYC request not found' })
  async reviewOwnerKycRequest(
    @Req() req: any,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() dto: AdminReviewOwnerKycDto,
  ) {
    const adminId = req.user?.id || req.headers['x-user-id'];
    return this.usersService.reviewOwnerKycRequest(adminId, requestId, dto);
  }
}