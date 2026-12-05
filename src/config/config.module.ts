import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validate } from './env.config';
import { commonConfig } from './common.config';
import { databaseConfig } from './database.config';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate,
      load: [commonConfig, databaseConfig],
    }),
  ],
})
export class AppConfigModule {}
