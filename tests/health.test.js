'use strict';

/**
 * Smoke tests for the scaffold: the app boots, the envelope shape matches
 * api-contract.md §0, and unknown routes fall through to the error middleware.
 */

const request = require('supertest');
const app = require('../src/app');

describe('GET /api/health', () => {
  it('returns a success envelope', async () => {
    const response = await request(app).get('/api/health').expect(200);

    expect(response.body.success).toBe(true);
    expect(response.body.data.status).toBe('ok');
    expect(response.body).not.toHaveProperty('meta');
  });
});

describe('unknown routes', () => {
  it('returns a NOT_FOUND error envelope', async () => {
    const response = await request(app).get('/api/does-not-exist').expect(404);

    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('NOT_FOUND');
    expect(typeof response.body.error.message).toBe('string');
  });
});
