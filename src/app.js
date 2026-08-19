'use strict';

/**
 * Express application wiring.
 *
 * Kept free of `listen()` so tests can mount the app with supertest without
 * binding a port — `src/server.js` owns the process lifecycle.
 *
 * Feature routers are registered in `src/routes/` and mounted here as they land;
 * this phase only sets up the shared middleware chain, the health endpoint and
 * the error handling described in api-contract.md §0.
 */

const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');

const env = require('./config/env');
const requestLogger = require('./middlewares/requestLogger');
const notFound = require('./middlewares/notFound');
const errorHandler = require('./middlewares/errorHandler');
const { success, error } = require('./utils/apiResponse');

const app = express();

app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(cors({ origin: env.cors.origin, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(requestLogger);

/** Global limiter; answers with the contract's RATE_LIMITED envelope. */
const apiLimiter = rateLimit({
  windowMs: env.rateLimit.windowMs,
  max: env.rateLimit.max,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.isTest,
  handler: (_req, res) => {
    res.status(429).json(error('RATE_LIMITED', 'Too many requests, please retry later.'));
  }
});

app.use('/api', apiLimiter);

/** Liveness probe — also the smoke test for the scaffold. */
app.get('/api/health', (_req, res) => {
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

// Feature routers mount here, e.g.:
// app.use('/api/auth', require('./routes/auth.routes'));

app.use(notFound);
app.use(errorHandler);

module.exports = app;
