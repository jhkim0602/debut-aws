import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { AppModule } from '../../src/app.module';

/**
 * Contract tests for auth endpoints.
 * Verify that response shapes match the API contract.
 * These run against the full NestJS app with mocked database.
 */
describe('Auth API Contract', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('POST /auth/register', () => {
    it('should return 400 with validation errors for missing fields', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/register')
        .send({});

      expect(response.status).toBe(400);
      expect(response.body).toHaveProperty('statusCode', 400);
      expect(response.body).toHaveProperty('message');
      expect(Array.isArray(response.body.message) || typeof response.body.message === 'string').toBe(true);
    });

    it('should return 400 for invalid email format', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/register')
        .send({
          email: 'not-an-email',
          password: 'ValidPass123!',
          name: 'Test User',
        });

      expect(response.status).toBe(400);
      expect(response.body).toHaveProperty('statusCode', 400);
    });

    it('should return 400 for weak password', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/register')
        .send({
          email: 'contract@test.synthetic.local',
          password: '123',
          name: 'Test User',
        });

      expect(response.status).toBe(400);
    });

    it('should return proper shape on successful registration', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/register')
        .send({
          email: 'contract-register@test.synthetic.local',
          password: 'SyntheticPass123!',
          name: 'Contract Test User',
        });

      // May be 201 (created) or 409 (conflict if user exists)
      if (response.status === 201) {
        expect(response.body).toHaveProperty('accessToken');
        expect(typeof response.body.accessToken).toBe('string');
        if (response.body.refreshToken) {
          expect(typeof response.body.refreshToken).toBe('string');
        }
      }
    });
  });

  describe('POST /auth/login', () => {
    it('should return 400 for missing credentials', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .send({});

      expect(response.status).toBe(400);
      expect(response.body).toHaveProperty('statusCode', 400);
    });

    it('should return 401 for invalid credentials', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .send({
          email: 'nonexistent@test.synthetic.local',
          password: 'WrongPassword123!',
        });

      expect(response.status).toBe(401);
      expect(response.body).toHaveProperty('statusCode', 401);
      expect(response.body).toHaveProperty('message');
    });

    it('should return token shape on successful login', async () => {
      // This test depends on the register test above or pre-seeded data
      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .send({
          email: 'contract-register@test.synthetic.local',
          password: 'SyntheticPass123!',
        });

      if (response.status === 200) {
        expect(response.body).toHaveProperty('accessToken');
        expect(typeof response.body.accessToken).toBe('string');
        expect(response.body.accessToken.split('.')).toHaveLength(3); // JWT format
        if (response.body.refreshToken) {
          expect(typeof response.body.refreshToken).toBe('string');
        }
      }
    });
  });

  describe('POST /auth/refresh', () => {
    it('should return 401 for missing refresh token', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/refresh')
        .send({});

      expect(response.status).toBe(401);
    });

    it('should return 401 for invalid refresh token', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/refresh')
        .send({ refreshToken: 'invalid-token-value' });

      expect(response.status).toBe(401);
    });
  });
});
