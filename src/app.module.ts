import { Module } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { randomUUID } from 'crypto';
import type { IncomingMessage } from 'http';
import { AppConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './modules/health/health.module';
import { UnitsModule } from './modules/units/units.module';
import { ExercisesModule } from './modules/exercises/exercises.module';
import { WorkoutsModule } from './modules/workouts/workouts.module';
import { PersonalRecordsModule } from './modules/personal-records/personal-records.module';
import { commonConfig, NodeEnv } from './config/common.config';

@Module({
  imports: [
    AppConfigModule,
    LoggerModule.forRootAsync({
      inject: [commonConfig.KEY],
      useFactory: (common: ConfigType<typeof commonConfig>) => ({
        pinoHttp: {
          level: common.logLevel,
          transport:
            common.nodeEnv !== NodeEnv.Production
              ? { target: 'pino-pretty', options: { colorize: true } }
              : undefined,
          genReqId: (req: IncomingMessage): string => {
            const header = req.headers['x-request-id'];
            return (Array.isArray(header) ? header[0] : header) ?? randomUUID();
          },
        },
      }),
    }),
    DatabaseModule,
    HealthModule,
    UnitsModule,
    ExercisesModule,
    WorkoutsModule,
    PersonalRecordsModule,
  ],
})
export class AppModule {}
