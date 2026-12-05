import { DataSource } from 'typeorm';
import * as dotenv from 'dotenv';
import { SnakeNamingStrategy } from './snake-naming.strategy';

dotenv.config();

export const AppDataSource = new DataSource({
  type: 'postgres',
  host: process.env.POSTGRES_HOST,
  port: Number(process.env.POSTGRES_PORT),
  username: process.env.POSTGRES_USER,
  password: process.env.POSTGRES_PASSWORD,
  database: process.env.POSTGRES_DB,
  // __dirname resolves to src/database/ in ts-jest (TypeScript source) and
  // dist/database/ after compilation, so both .ts and .js are listed to cover
  // both contexts without requiring a compiled dist/ during tests.
  entities: [
    __dirname + '/../modules/**/*.entity.ts',
    __dirname + '/../modules/**/*.entity.js',
  ],
  migrations: ['dist/database/migrations/*.js'],
  synchronize: false,
  logging: false,
  namingStrategy: new SnakeNamingStrategy(),
});
