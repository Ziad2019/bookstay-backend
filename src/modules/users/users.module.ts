import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  OwnerKycRequest,
  OwnerPayoutMethod,
  OwnerProfile,
  User,
  UserStats,
} from './entities';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      User,
      OwnerProfile,
      UserStats,
      OwnerKycRequest,
      OwnerPayoutMethod,
    ]),
  ],
  controllers: [UsersController],
  providers: [UsersService],
  exports: [UsersService, TypeOrmModule],
})
export class UsersModule {}