import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { AppModule } from '../../src/app.module';
import { setupTestDatabase, teardownTestDatabase } from '../test-db.helper';

describe('Health Check (integration)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const { connectionUri } = await setupTestDatabase();
    process.env.DATABASE_URL = connectionUri;

    // Auth env vars needed by JwtStrategy — use dummy values since
    // we don't hit authenticated endpoints in this test
    process.env.COGNITO_USER_POOL_ID = process.env.COGNITO_USER_POOL_ID || 'us-east-1_TestPool';
    process.env.COGNITO_REGION = process.env.COGNITO_REGION || 'us-east-1';
    process.env.COGNITO_CLIENT_ID = process.env.COGNITO_CLIENT_ID || 'test-client-id';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  }, 60000);

  afterAll(async () => {
    if (app) await app.close();
    await teardownTestDatabase();
  });

  it('GET /health returns ok with db connected', () => {
    return request(app.getHttpServer())
      .get('/health')
      .expect(200)
      .expect((res) => {
        expect(res.body.status).toBe('ok');
      });
  });
});
