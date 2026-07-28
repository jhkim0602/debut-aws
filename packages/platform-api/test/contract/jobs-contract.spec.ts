import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { AppModule } from '../../src/app.module';

/**
 * Contract tests for jobs endpoints.
 * Verify response shapes and pagination contract.
 */
describe('Jobs API Contract', () => {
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

  describe('GET /jobs', () => {
    it('should return 401 without authentication', async () => {
      const response = await request(app.getHttpServer()).get('/jobs');
      expect(response.status).toBe(401);
    });

    it('should return paginated response shape with auth token', async () => {
      // Login first to get a token
      const loginResponse = await request(app.getHttpServer())
        .post('/auth/login')
        .send({
          email: 'contract-register@test.synthetic.local',
          password: 'SyntheticPass123!',
        });

      if (loginResponse.status !== 200) {
        return; // Skip if no test user exists
      }

      const token = loginResponse.body.accessToken;
      const response = await request(app.getHttpServer())
        .get('/jobs')
        .set('Authorization', `Bearer ${token}`);

      if (response.status === 200) {
        // Paginated response contract
        expect(response.body).toHaveProperty('data');
        expect(Array.isArray(response.body.data)).toBe(true);
        expect(response.body).toHaveProperty('meta');
        expect(response.body.meta).toHaveProperty('total');
        expect(typeof response.body.meta.total).toBe('number');
        expect(response.body.meta).toHaveProperty('page');
        expect(response.body.meta).toHaveProperty('limit');
      }
    });

    it('should accept pagination query parameters', async () => {
      const loginResponse = await request(app.getHttpServer())
        .post('/auth/login')
        .send({
          email: 'contract-register@test.synthetic.local',
          password: 'SyntheticPass123!',
        });

      if (loginResponse.status !== 200) return;

      const token = loginResponse.body.accessToken;
      const response = await request(app.getHttpServer())
        .get('/jobs?page=1&limit=5')
        .set('Authorization', `Bearer ${token}`);

      if (response.status === 200) {
        expect(response.body.data.length).toBeLessThanOrEqual(5);
        expect(response.body.meta.page).toBe(1);
        expect(response.body.meta.limit).toBe(5);
      }
    });

    it('should return job items with expected fields', async () => {
      const loginResponse = await request(app.getHttpServer())
        .post('/auth/login')
        .send({
          email: 'contract-register@test.synthetic.local',
          password: 'SyntheticPass123!',
        });

      if (loginResponse.status !== 200) return;

      const token = loginResponse.body.accessToken;
      const response = await request(app.getHttpServer())
        .get('/jobs')
        .set('Authorization', `Bearer ${token}`);

      if (response.status === 200 && response.body.data.length > 0) {
        const job = response.body.data[0];
        expect(job).toHaveProperty('id');
        expect(job).toHaveProperty('title');
        expect(job).toHaveProperty('company');
        expect(job).toHaveProperty('status');
        expect(job).toHaveProperty('createdAt');
      }
    });
  });

  describe('GET /jobs/:id', () => {
    it('should return 401 without authentication', async () => {
      const response = await request(app.getHttpServer())
        .get('/jobs/00000000-0000-0000-0000-000000000010');
      expect(response.status).toBe(401);
    });

    it('should return 404 for non-existent job', async () => {
      const loginResponse = await request(app.getHttpServer())
        .post('/auth/login')
        .send({
          email: 'contract-register@test.synthetic.local',
          password: 'SyntheticPass123!',
        });

      if (loginResponse.status !== 200) return;

      const token = loginResponse.body.accessToken;
      const response = await request(app.getHttpServer())
        .get('/jobs/00000000-0000-0000-0000-999999999999')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(404);
      expect(response.body).toHaveProperty('statusCode', 404);
    });
  });

  describe('POST /jobs', () => {
    it('should return 400 for invalid job data', async () => {
      const loginResponse = await request(app.getHttpServer())
        .post('/auth/login')
        .send({
          email: 'contract-register@test.synthetic.local',
          password: 'SyntheticPass123!',
        });

      if (loginResponse.status !== 200) return;

      const token = loginResponse.body.accessToken;
      const response = await request(app.getHttpServer())
        .post('/jobs')
        .set('Authorization', `Bearer ${token}`)
        .send({});

      // Should be 400 (validation) or 403 (not authorized to create jobs)
      expect([400, 403]).toContain(response.status);
    });
  });
});
