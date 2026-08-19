'use strict';

/**
 * Project routes addressed by project id — api-contract.md §3.
 * Mounted at `/api/projects`.
 */

const express = require('express');

const projectController = require('../controllers/project.controller');
const queueController = require('../controllers/queue.controller');
const { updateProjectValidator, projectIdParamValidator } = require('../validators/project.validator');
const {
  createQueueValidator,
  projectIdParamValidator: queueProjectIdValidator
} = require('../validators/queue.validator');
const validate = require('../middlewares/validate.middleware');
const authenticate = require('../middlewares/auth.middleware');

const router = express.Router();

router.use(authenticate);

router.get('/:id', projectIdParamValidator, validate, projectController.getById);
router.patch('/:id', updateProjectValidator, validate, projectController.update);
router.delete('/:id', projectIdParamValidator, validate, projectController.remove);

// Queues live under their project (§4); queue-id routes are in queue.routes.js.
router.post('/:projectId/queues', createQueueValidator, validate, queueController.create);
router.get('/:projectId/queues', queueProjectIdValidator, validate, queueController.listByProject);

module.exports = router;
