'use strict';

/**
 * Logger for the worker and scheduler processes.
 *
 * Shares the winston configuration (and log files) with the API, but tags every
 * line with the process role and hostname/pid so a job's lifecycle can be traced
 * across processes.
 */

const os = require('os');
const { createServiceLogger } = require('../src/config/logger');

/**
 * Creates a logger for one worker-side process.
 *
 * @param {string} [role='worker'] - Process role, e.g. `worker` or `scheduler`.
 * @param {object} [meta={}] - Extra fields attached to every line, e.g. `{ workerId }`.
 * @returns {import('winston').Logger} The tagged logger.
 */
function createWorkerLogger(role = 'worker', meta = {}) {
  return createServiceLogger(role, { hostname: os.hostname(), pid: process.pid, ...meta });
}

module.exports = createWorkerLogger();
module.exports.createWorkerLogger = createWorkerLogger;
