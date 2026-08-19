'use strict';

/**
 * Queue HTTP handlers — api-contract.md §4.
 */

const queueService = require('../services/queue.service');
const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const { parsePagination, parseSort, buildMeta } = require('../utils/pagination');

/** Fields a client may sort the queue list by. */
const SORTABLE_FIELDS = ['createdAt', 'updatedAt', 'name', 'priority'];

/** `POST /api/projects/:projectId/queues` → 201, with its retry policy. */
const create = asyncHandler(async (req, res) => {
  const { name, priority, concurrencyLimit, retryPolicy } = req.body;
  const queue = await queueService.createQueue(req.user.id, req.params.projectId, {
    name,
    priority,
    concurrencyLimit,
    retryPolicy
  });
  sendSuccess(res, 201, queue);
});

/** `GET /api/projects/:projectId/queues` → 200, paginated with a stats summary. */
const listByProject = asyncHandler(async (req, res) => {
  const pagination = parsePagination(req.query);
  const orderBy = parseSort(req.query.sort, SORTABLE_FIELDS);

  const { queues, total } = await queueService.listQueuesForProject(req.user.id, req.params.projectId, {
    skip: pagination.skip,
    take: pagination.take,
    orderBy
  });

  sendSuccess(res, 200, queues, buildMeta(total, pagination.page, pagination.limit));
});

/** `GET /api/queues/:id` → 200. */
const getById = asyncHandler(async (req, res) => {
  const queue = await queueService.getQueueById(req.user.id, req.params.id);
  sendSuccess(res, 200, queue);
});

/** `PATCH /api/queues/:id` → 200. */
const update = asyncHandler(async (req, res) => {
  const { name, priority, concurrencyLimit, retryPolicy } = req.body;
  const changes = {};
  if (name !== undefined) changes.name = name;
  if (priority !== undefined) changes.priority = priority;
  if (concurrencyLimit !== undefined) changes.concurrencyLimit = concurrencyLimit;
  if (retryPolicy !== undefined) changes.retryPolicy = retryPolicy;

  const queue = await queueService.updateQueue(req.user.id, req.params.id, changes);
  sendSuccess(res, 200, queue);
});

/** `POST /api/queues/:id/pause` → 200. */
const pause = asyncHandler(async (req, res) => {
  const queue = await queueService.setQueuePaused(req.user.id, req.params.id, true);
  sendSuccess(res, 200, queue);
});

/** `POST /api/queues/:id/resume` → 200. */
const resume = asyncHandler(async (req, res) => {
  const queue = await queueService.setQueuePaused(req.user.id, req.params.id, false);
  sendSuccess(res, 200, queue);
});

/** `DELETE /api/queues/:id` → 200; jobs cascade (§1). */
const remove = asyncHandler(async (req, res) => {
  await queueService.deleteQueue(req.user.id, req.params.id);
  sendSuccess(res, 200, { id: req.params.id, deleted: true });
});

/** `GET /api/queues/:id/stats` → 200. */
const stats = asyncHandler(async (req, res) => {
  const payload = await queueService.getQueueStats(req.user.id, req.params.id);
  sendSuccess(res, 200, payload);
});

module.exports = { create, listByProject, getById, update, pause, resume, remove, stats };
