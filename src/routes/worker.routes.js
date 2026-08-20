'use strict';

/**
 * Read-only worker routes — api-contract.md §7. Mounted at `/api/workers`.
 *
 * Display only: the worker process writes its own rows through Prisma and never
 * calls these endpoints.
 */

const express = require('express');

const workerController = require('../controllers/worker.controller');
const { listWorkersValidator, workerIdParamValidator } = require('../validators/worker.validator');
const validate = require('../middlewares/validate.middleware');
const authenticate = require('../middlewares/auth.middleware');

const router = express.Router();

router.use(authenticate);

router.get('/', listWorkersValidator, validate, workerController.list);
router.get('/:id', workerIdParamValidator, validate, workerController.getById);

module.exports = router;
