import 'dotenv/config';
import { DataSource } from 'typeorm';
import {
  OwnerKycRequest,
  OwnerPayoutMethod,
  OwnerProfile,
  User,
  UserStats,
} from '../modules/users/entities';
import { InitUnifiedSchema1700000000000 } from './migrations/1700000000000-InitUnifiedSchema';

export const AppDataSource = new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 5432),
  username: process.env.DB_USERNAME || 'bookstay',
  password: process.env.DB_PASSWORD || 'bookstay_dev_pass',
  database: process.env.DB_NAME || 'bookstay_db',
  entities: [User, OwnerProfile, UserStats, OwnerKycRequest, OwnerPayoutMethod],
  migrations: [InitUnifiedSchema1700000000000],
  synchronize: false,
});
