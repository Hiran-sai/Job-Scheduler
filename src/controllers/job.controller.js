'use strict';

/**
 * Job HTTP handlers — api-contract.md §5.
 */

const jobService = require('../services/job.service');
const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const { parsePagination, parseSort, buildMeta } = require('../utils/pagination');

/** Fields a client may sort job lists by. */
const SORTABLE_FIELDS = ['createdAt', 'updatedAt', 'runAt', 'priority', 'status'];

/** Query params that narrow a job list (§0). */
const FILTER_FIELDS = ['status', 'type', 'queueId', 'projectId', 'from', 'to'];

/**
 * Picks the recognized filters out of a query string.
 *
 * @param {object} query - `req.query`.
 * @returns {object} Only the filter fields that were supplied.
 */
function pickFilters(query) {
  return FILTER_FIELDS.reduce((filters, field) => {
    if (query[field] !== undefined && query[field] !== '') {
      filters[field] = query[field];
    }
    return filters;
  }, {});
}

/**
 * `POST /api/queues/:queueId/jobs` → 201.
 * Recurring jobs return the scheduled-job template instead of a job row (§5).
 */
const create = asyncHandler(async (req, res) => {
  const { kind, record } = await jobService.createJob(req.user.id, req.params.queueId, req.body);

  sendSuccess(res, 201, kind === 'scheduledJob' ? { scheduledJob: record } : record);
});

/** `GET /api/queues/:queueId/jobs` → 200, paginated. */
const listByQueue = asyncHandler(async (req, res) => {
  const pagination = parsePagination(req.query);
  const orderBy = parseSort(req.query.sort, SORTABLE_FIELDS);

  const { jobs, total } = await jobService.listJobsForQueue(req.user.id, req.params.queueId, pickFilters(req.query), {
    skip: pagination.skip,
    take: pagination.take,
    orderBy
  });

  sendSuccess(res, 200, jobs, buildMeta(total, pagination.page, pagination.limit));
});

/** `GET /api/jobs` → 200, cross-queue explorer, paginated. */
const list = asyncHandler(async (req, res) => {
  const pagination = parsePagination(req.query);
  const orderBy = parseSort(req.query.sort, SORTABLE_FIELDS);

  const { jobs, total } = await jobService.listJobs(req.user.id, pickFilters(req.query), {
    skip: pagination.skip,
    take: pagination.take,
    orderBy
  });

  sendSuccess(res, 200, jobs, buildMeta(total, pagination.page, pagination.limit));
});

/** `GET /api/jobs/:id` → 200, job plus its latest execution. */
const getById = asyncHandler(async (req, res) => {
  const job = await jobService.getJobById(req.user.id, req.params.id);
  sendSuccess(res, 200, job);
});

/** Fields a client may sort executions by; newest attempt first by default. */
const EXECUTION_SORT_FIELDS = ['attemptNumber', 'startedAt', 'finishedAt', 'durationMs'];

/** Fields a client may sort logs by; newest line first by default. */
const LOG_SORT_FIELDS = ['timestamp', 'level'];

/** `GET /api/jobs/:id/executions` → 200, paginated, newest attempt first. */
const listExecutions = asyncHandler(async (req, res) => {
  const pagination = parsePagination(req.query);
  const orderBy = parseSort(req.query.sort, EXECUTION_SORT_FIELDS, { attemptNumber: 'desc' });

  const { executions, total } = await jobService.listExecutions(req.user.id, req.params.id, {
    skip: pagination.skip,
    take: pagination.take,
    orderBy
  });

  sendSuccess(res, 200, executions, buildMeta(total, pagination.page, pagination.limit));
});

/** `GET /api/jobs/:id/logs` → 200, paginated, newest first, `?executionId=&level=`. */
const listLogs = asyncHandler(async (req, res) => {
  const pagination = parsePagination(req.query);
  const orderBy = parseSort(req.query.sort, LOG_SORT_FIELDS, { timestamp: 'desc' });

  const { logs, total } = await jobService.listLogs(
    req.user.id,
    req.params.id,
    { executionId: req.query.executionId, level: req.query.level },
    { skip: pagination.skip, take: pagination.take, orderBy }
  );

  sendSuccess(res, 200, logs, buildMeta(total, pagination.page, pagination.limit));
});

/** `POST /api/jobs/:id/retry` → 200. */
const retry = asyncHandler(async (req, res) => {
  const job = await jobService.retryJob(req.user.id, req.params.id);
  sendSuccess(res, 200, job);
});

/** `POST /api/jobs/:id/cancel` → 200. */
const cancel = asyncHandler(async (req, res) => {
  const job = await jobService.cancelJob(req.user.id, req.params.id);
  sendSuccess(res, 200, job);
});

/** `DELETE /api/jobs/:id` → 200. */
const remove = asyncHandler(async (req, res) => {
  await jobService.deleteJob(req.user.id, req.params.id);
  sendSuccess(res, 200, { id: req.params.id, deleted: true });
});

module.exports = { create, listByQueue, list, getById, listExecutions, listLogs, retry, cancel, remove };
