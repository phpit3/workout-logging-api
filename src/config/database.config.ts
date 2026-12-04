import { registerAs } from '@nestjs/config';
import { IsString } from 'class-validator';

export class DatabaseConfig {
  @IsString()
  DATABASE_URL!: string;
}

export const databaseConfig = registerAs('database', () => ({
  url: process.env['DATABASE_URL'] as string,
}));
