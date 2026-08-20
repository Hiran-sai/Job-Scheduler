'use strict';

/**
 * Root API router — everything below is mounted under `/api` by `src/app.js`.
 * Feature routers are added here as each module lands, so `app.js` never needs
 * to change again.
 */

const express = require('express');

const env = require('../config/env');
const { success } = require('../utils/apiResponse');

const router = express.Router();

/** Liveness probe. */
router.get('/health', (_req, res) => {
  res.json(
    success({
      status: 'ok',
      service: 'job-scheduler-api',
      environment: env.nodeEnv,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString()
    })
  );
});

router.use('/auth', require('./auth.routes'));
router.use('/organizations', require('./organization.routes'));
router.use('/projects', require('./project.routes'));
router.use('/queues', require('./queue.routes'));
router.use('/jobs', require('./job.routes'));
router.use('/dlq', require('./dlq.routes'));
router.use('/workers', require('./worker.routes'));

module.exports = router;
