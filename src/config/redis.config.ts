import { registerAs } from '@nestjs/config';
import { IsBoolean, IsString } from 'class-validator';
import { Transform } from 'class-transformer';

export class RedisConfig {
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  CACHE_ENABLED: boolean = false;

  @IsString()
  REDIS_URL: string = 'redis://localhost:6379';
}

export const redisConfig = registerAs('redis', () => ({
  url: process.env['REDIS_URL'] ?? 'redis://localhost:6379',
  cacheEnabled: process.env['CACHE_ENABLED'] === 'true',
}));
