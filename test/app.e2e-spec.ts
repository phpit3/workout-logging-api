import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { createTestApp } from './helpers/create-test-app';

describe('App (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    ({ app } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  describe('GET /health', () => {
    it('returns 200 with status ok', async () => {
      const res = await request(app.getHttpServer()).get('/health');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ok' });
    });
  });

  describe('unknown route', () => {
    it('returns standard error shape with NOT_FOUND code', async () => {
      const res = await request(app.getHttpServer()).get('/nonexistent');
      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({
        error: {
          code: 'NOT_FOUND',
          details: [],
        },
        requestId: expect.any(String),
      });
    });
  });
});
