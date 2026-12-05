import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { AppModule } from '../../src/app.module';
import { GlobalExceptionFilter } from '../../src/common/errors/exception.filter';

/**
 * Builds DATABASE_URL from individual POSTGRES_* environment variables.
 *
 * dotenv does NOT expand ${VAR} references inside values, so a .env entry like
 *   DATABASE_URL=postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@...
 * is read as a literal string.  Reading the individual variables and assembling
 * the URL here is the reliable solution.
 */
function resolveDatabaseUrl(): void {
  const {
    POSTGRES_USER,
    POSTGRES_PASSWORD,
    POSTGRES_HOST = 'localhost',
    POSTGRES_PORT = '5432',
    POSTGRES_DB,
  } = process.env;

  if (POSTGRES_USER && POSTGRES_DB) {
    process.env['DATABASE_URL'] =
      `postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${POSTGRES_DB}`;
  }
}

export async function createTestApp(): Promise<{
  app: INestApplication;
  moduleFixture: TestingModule;
}> {
  resolveDatabaseUrl();

  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleFixture.createNestApplication({ bufferLogs: true });
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new GlobalExceptionFilter());
  await app.init();

  return { app, moduleFixture };
}
