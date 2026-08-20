'use strict';

/**
 * Dead letter queue HTTP handlers — api-contract.md §8.
 */

const dlqService = require('../services/dlq.service');
const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const { parsePagination, parseSort, buildMeta } = require('../utils/pagination');

/** Fields a client may sort the dead letter list by. */
const SORTABLE_FIELDS = ['failedAt', 'attemptsMade'];

/** `GET /api/queues/:queueId/dlq` → 200, paginated. */
const list = asyncHandler(async (req, res) => {
  const pagination = parsePagination(req.query);
  const orderBy = parseSort(req.query.sort, SORTABLE_FIELDS, { failedAt: 'desc' });

  const { entries, total } = await dlqService.listDeadLetterEntries(req.user.id, req.params.queueId, {
    skip: pagination.skip,
    take: pagination.take,
    orderBy
  });

  sendSuccess(res, 200, entries, buildMeta(total, pagination.page, pagination.limit));
});

/** `POST /api/dlq/:jobId/requeue` → 200, job back to queued with attempts reset. */
const requeue = asyncHandler(async (req, res) => {
  const job = await dlqService.requeueDeadLetterJob(req.user.id, req.params.jobId);
  sendSuccess(res, 200, job);
});

module.exports = { list, requeue };
