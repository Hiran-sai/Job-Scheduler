'use strict';

/**
 * Jest `setupFiles` hook: guarantees the variables `src/config/env.js` requires
 * exist before any module under test loads it.
 */

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/job_scheduler_test?schema=public';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.PORT = process.env.PORT || '4000';
process.env.LOG_DIR = process.env.LOG_DIR || 'logs';
