'use strict';

/**
 * Middleware and pagination-helper behaviour, exercised through throwaway
 * Express apps so no route or database is involved.
 */

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { body } = require('express-validator');

const env = require('../src/config/env');
const authenticate = require('../src/middlewares/auth.middleware');
const validate = require('../src/middlewares/validate.middleware');
const { createRateLimiter } = require('../src/middlewares/rateLimiter.middleware');
const errorHandler = require('../src/middlewares/errorHandler.middleware');
const ApiError = require('../src/utils/ApiError');
const { parsePagination, parseSort, buildMeta } = require('../src/utils/pagination');

/**
 * Builds a minimal app around the middleware under test.
 *
 * @param {...import('express').RequestHandler} middlewares - Chain to mount on GET/POST `/`.
 * @returns {import('express').Express} The app, with the error handler attached.
 */
function buildApp(...middlewares) {
  const app = express();
  app.use(express.json());
  app.all('/', ...middlewares, (req, res) => res.json({ success: true, data: req.user || null }));
  app.use(errorHandler);
  return app;
}

describe('auth.middleware', () => {
  it('rejects a request with no Authorization header', async () => {
    const response = await request(buildApp(authenticate)).get('/').expect(401);

    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('UNAUTHORIZED');
    expect(response.body.error.message).toBe('Authentication required');
  });

  it('rejects a malformed scheme', async () => {
    const response = await request(buildApp(authenticate))
      .get('/')
      .set('Authorization', 'Basic abc123')
      .expect(401);

    expect(response.body.error.message).toBe('Authentication required');
  });

  it('rejects a token signed with the wrong secret', async () => {
    const forged = jwt.sign({ sub: 'user-1', email: 'a@b.c' }, 'not-the-secret');
    const response = await request(buildApp(authenticate))
      .get('/')
      .set('Authorization', `Bearer ${forged}`)
      .expect(401);

    expect(response.body.error.message).toBe('Invalid token');
  });

  it('reports an expired token distinctly', async () => {
    const expired = jwt.sign({ sub: 'user-1', email: 'a@b.c' }, env.jwt.secret, { expiresIn: '-1s' });
    const response = await request(buildApp(authenticate))
      .get('/')
      .set('Authorization', `Bearer ${expired}`)
      .expect(401);

    expect(response.body.error.message).toBe('Token expired');
  });

  it('attaches req.user for a valid token', async () => {
    const token = jwt.sign({ sub: 'user-1', email: 'user@example.com' }, env.jwt.secret, { expiresIn: '1h' });
    const response = await request(buildApp(authenticate))
      .get('/')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(response.body.data).toEqual({ id: 'user-1', email: 'user@example.com' });
  });
});

describe('validate.middleware', () => {
  const chain = [body('email').isEmail().withMessage('must be a valid email'), body('password').isLength({ min: 8 })];

  it('returns field-level details for each failure', async () => {
    const response = await request(buildApp(...chain, validate))
      .post('/')
      .send({ email: 'nope', password: 'short' })
      .expect(400);

    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.details).toEqual(
      expect.arrayContaining([
        { field: 'email', message: 'must be a valid email' },
        expect.objectContaining({ field: 'password' })
      ])
    );
  });

  it('passes a valid body through', async () => {
    await request(buildApp(...chain, validate))
      .post('/')
      .send({ email: 'user@example.com', password: 'longenough' })
      .expect(200);
  });
});

describe('rateLimiter.middleware', () => {
  it('answers with the RATE_LIMITED envelope once the limit is exceeded', async () => {
    const limiter = createRateLimiter({
      windowMs: 60_000,
      limit: 2,
      message: 'Too many authentication attempts, please retry later.'
    });
    const app = buildApp(limiter);

    await request(app).get('/').expect(200);
    await request(app).get('/').expect(200);
    const blocked = await request(app).get('/').expect(429);

    expect(blocked.body.success).toBe(false);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });
});

describe('errorHandler.middleware', () => {
  it('maps an ApiError to its status and code', async () => {
    const app = buildApp(() => {
      throw ApiError.conflict('Queue name already taken');
    });
    const response = await request(app).get('/').expect(409);

    expect(response.body.error).toEqual({ code: 'CONFLICT', message: 'Queue name already taken' });
  });

  it('maps an unexpected error to 500 INTERNAL_ERROR', async () => {
    const app = buildApp(() => {
      throw new TypeError('cannot read property of undefined');
    });
    const response = await request(app).get('/').expect(500);

    expect(response.body.error.code).toBe('INTERNAL_ERROR');
  });

  it('catches rejections from async handlers', async () => {
    const app = buildApp(async () => {
      throw ApiError.notFound('Job not found');
    });
    const response = await request(app).get('/').expect(404);

    expect(response.body.error.code).toBe('NOT_FOUND');
  });
});

describe('pagination', () => {
  it('defaults page and limit', () => {
    expect(parsePagination({})).toEqual({
      page: 1,
      limit: env.pagination.defaultLimit,
      skip: 0,
      take: env.pagination.defaultLimit
    });
  });

  it('computes skip from page and limit', () => {
    expect(parsePagination({ page: '3', limit: '20' })).toEqual({ page: 3, limit: 20, skip: 40, take: 20 });
  });

  it('clamps limit to the configured maximum', () => {
    const { limit } = parsePagination({ limit: String(env.pagination.maxLimit + 500) });
    expect(limit).toBe(env.pagination.maxLimit);
  });

  it('rejects a non-numeric page', () => {
    expect(() => parsePagination({ page: 'abc' })).toThrow(ApiError);
  });

  it('parses sort direction and rejects unknown fields', () => {
    expect(parseSort('-createdAt', ['createdAt', 'name'])).toEqual({ createdAt: 'desc' });
    expect(parseSort('name', ['createdAt', 'name'])).toEqual({ name: 'asc' });
    expect(parseSort(undefined, ['createdAt'])).toEqual({ createdAt: 'desc' });
    expect(() => parseSort('password', ['createdAt'])).toThrow(ApiError);
  });

  it('builds the meta block from (total, page, limit)', () => {
    expect(buildMeta(57, 1, 20)).toEqual({ page: 1, limit: 20, total: 57, totalPages: 3 });
  });
});
