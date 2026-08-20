'use strict';

/**
 * Worker HTTP handlers — api-contract.md §7, read-only.
 */

const workerService = require('../services/worker.service');
const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const { parsePagination, parseSort, buildMeta } = require('../utils/pagination');

/** Fields a client may sort the worker list by. */
const SORTABLE_FIELDS = ['lastHeartbeatAt', 'startedAt', 'hostname', 'status'];

/** Query params that narrow the worker list. */
const FILTER_FIELDS = ['queueId', 'projectId', 'status'];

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

/** `GET /api/workers` → 200, paginated, freshest heartbeat first. */
const list = asyncHandler(async (req, res) => {
  const pagination = parsePagination(req.query);
  const orderBy = parseSort(req.query.sort, SORTABLE_FIELDS, { lastHeartbeatAt: 'desc' });

  const { workers, total } = await workerService.listWorkers(req.user.id, pickFilters(req.query), {
    skip: pagination.skip,
    take: pagination.take,
    orderBy
  });

  sendSuccess(res, 200, workers, buildMeta(total, pagination.page, pagination.limit));
});

/** `GET /api/workers/:id` → 200, with recent heartbeat history. */
const getById = asyncHandler(async (req, res) => {
  const worker = await workerService.getWorkerById(req.user.id, req.params.id);
  sendSuccess(res, 200, worker);
});

module.exports = { list, getById };
