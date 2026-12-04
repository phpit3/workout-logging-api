import { registerAs } from '@nestjs/config';
import { IsEnum, IsInt, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';

export enum NodeEnv {
  Development = 'development',
  Production = 'production',
  Test = 'test',
}

export class CommonConfig {
  @IsEnum(NodeEnv)
  NODE_ENV: NodeEnv = NodeEnv.Development;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number = 3000;

  @IsString()
  LOG_LEVEL: string = 'info';
}

export const commonConfig = registerAs('common', () => ({
  nodeEnv: (process.env['NODE_ENV'] ?? 'development') as NodeEnv,
  port: parseInt(process.env['PORT'] ?? '3000', 10),
  logLevel: process.env['LOG_LEVEL'] ?? 'info',
}));
