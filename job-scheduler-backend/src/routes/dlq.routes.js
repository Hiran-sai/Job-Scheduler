'use strict';

/**
 * Dead letter queue routes addressed by job id — api-contract.md §8.
 * Mounted at `/api/dlq`. The queue-scoped listing lives in `queue.routes.js`.
 */

const express = require('express');

const dlqController = require('../controllers/dlq.controller');
const { requeueValidator } = require('../validators/dlq.validator');
const validate = require('../middlewares/validate.middleware');
const authenticate = require('../middlewares/auth.middleware');

const router = express.Router();

router.use(authenticate);

router.post('/:jobId/requeue', requeueValidator, validate, dlqController.requeue);

module.exports = router;
