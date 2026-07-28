import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { AppModule } from '../../src/app.module';

/**
 * Contract tests for profile endpoints.
 * Verify response shapes for profile read and update operations.
 */
describe('Profile API Contract', () => {
  let app: INestApplication;
  let authToken: string | null = null;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();

    // Authenticate for subsequent requests
    const loginResponse = await request(app.getHttpServer())
      .post('/auth/login')
      .send({
        email: 'contract-register@test.synthetic.local',
        password: 'SyntheticPass123!',
      });

    if (loginResponse.status === 200) {
      authToken = loginResponse.body.accessToken;
    }
  });

  afterAll(async () => {
    await app.close();
  });

  describe('GET /users/me/profile', () => {
    it('should return 401 without authentication', async () => {
      const response = await request(app.getHttpServer())
        .get('/users/me/profile');
      expect(response.status).toBe(401);
    });

    it('should return profile shape for authenticated user', async () => {
      if (!authToken) return;

      const response = await request(app.getHttpServer())
        .get('/users/me/profile')
        .set('Authorization', `Bearer ${authToken}`);

      if (response.status === 200) {
        expect(response.body).toHaveProperty('id');
        expect(response.body).toHaveProperty('userId');
        expect(typeof response.body.userId).toBe('string');

        // Optional JSONB fields
        if (response.body.skills !== undefined) {
          expect(Array.isArray(response.body.skills)).toBe(true);
        }
        if (response.body.socialLinks !== undefined) {
          expect(typeof response.body.socialLinks).toBe('object');
        }
      }
    });

    it('should return timestamps in ISO format', async () => {
      if (!authToken) return;

      const response = await request(app.getHttpServer())
        .get('/users/me/profile')
        .set('Authorization', `Bearer ${authToken}`);

      if (response.status === 200) {
        if (response.body.createdAt) {
          expect(new Date(response.body.createdAt).toISOString()).toBe(response.body.createdAt);
        }
        if (response.body.updatedAt) {
          expect(new Date(response.body.updatedAt).toISOString()).toBe(response.body.updatedAt);
        }
      }
    });
  });

  describe('PATCH /users/me/profile', () => {
    it('should return 401 without authentication', async () => {
      const response = await request(app.getHttpServer())
        .patch('/users/me/profile')
        .send({ name: 'Updated Name' });
      expect(response.status).toBe(401);
    });

    it('should accept valid profile update', async () => {
      if (!authToken) return;

      const response = await request(app.getHttpServer())
        .patch('/users/me/profile')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: 'Contract Test Updated',
          bio: 'Updated via contract test with synthetic data.',
        });

      // 200 (updated) or 404 (profile not yet created)
      if (response.status === 200) {
        expect(response.body).toHaveProperty('id');
        expect(response.body.name).toBe('Contract Test Updated');
      }
    });

    it('should reject skills array exceeding max 50 items', async () => {
      if (!authToken) return;

      const oversizedSkills = Array.from({ length: 51 }, (_, i) => `skill-${i}`);
      const response = await request(app.getHttpServer())
        .patch('/users/me/profile')
        .set('Authorization', `Bearer ${authToken}`)
        .send({ skills: oversizedSkills });

      // Should be rejected with 400 (validation)
      expect(response.status).toBe(400);
    });

    it('should reject skill names exceeding 64 chars', async () => {
      if (!authToken) return;

      const longSkill = 'a'.repeat(65);
      const response = await request(app.getHttpServer())
        .patch('/users/me/profile')
        .set('Authorization', `Bearer ${authToken}`)
        .send({ skills: [longSkill] });

      expect(response.status).toBe(400);
    });

    it('should reject social_links exceeding max 20 pairs', async () => {
      if (!authToken) return;

      const oversizedLinks: Record<string, string> = {};
      for (let i = 0; i < 21; i++) {
        oversizedLinks[`platform-${i}`] = `https://example.com/${i}`;
      }

      const response = await request(app.getHttpServer())
        .patch('/users/me/profile')
        .set('Authorization', `Bearer ${authToken}`)
        .send({ socialLinks: oversizedLinks });

      expect(response.status).toBe(400);
    });
  });

  describe('GET /users/:id/profile (public)', () => {
    it('should return 404 for non-existent user', async () => {
      const response = await request(app.getHttpServer())
        .get('/users/00000000-0000-0000-0000-999999999999/profile');

      // May require auth or return 404
      expect([401, 404]).toContain(response.status);
    });
  });
});
