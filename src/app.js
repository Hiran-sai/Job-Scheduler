'use strict';

/**
 * Express application wiring: middleware registration and route mounting only —
 * no business logic, no `listen()`. Keeping the listener in `src/server.js`
 * lets tests mount this app with supertest without binding a port.
 *
 * Order matters: CORS and body parsing, then request logging, then the rate
 * limit, then routes, and finally the 404 and the central error handler, which
 * must be registered last for Express to route errors into it.
 */

const express = require('express');
const cors = require('cors');

const env = require('./config/env');
const requestLogger = require('./middlewares/requestLogger.middleware');
const { apiLimiter } = require('./middlewares/rateLimiter.middleware');
const notFound = require('./middlewares/notFound.middleware');
const errorHandler = require('./middlewares/errorHandler.middleware');
const { success } = require('./utils/apiResponse');

const app = express();

app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(cors({ origin: env.cors.origin, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(requestLogger);

app.use('/api', apiLimiter);

/** Liveness probe. */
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
