import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CommonConfig } from './common.config';
import { DatabaseConfig } from './database.config';
import { RedisConfig } from './redis.config';

function validateClass<T extends object>(
  cls: new () => T,
  config: Record<string, unknown>,
): void {
  const validated = plainToInstance(cls, config, {
    enableImplicitConversion: false,
  });
  const errors = validateSync(validated, { skipMissingProperties: false });
  if (errors.length > 0) {
    throw new Error(`${cls.name} validation failed:\n${errors.toString()}`);
  }
}

export function validate(
  config: Record<string, unknown>,
): Record<string, unknown> {
  validateClass(CommonConfig, config);
  validateClass(DatabaseConfig, config);
  validateClass(RedisConfig, config);
  return config;
}
