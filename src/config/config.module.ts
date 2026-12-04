import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validate } from './env.config';
import { commonConfig } from './common.config';
import { databaseConfig } from './database.config';
import { redisConfig } from './redis.config';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate,
      load: [commonConfig, databaseConfig, redisConfig],
    }),
  ],
})
export class AppConfigModule {}
