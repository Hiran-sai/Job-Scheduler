'use strict';

/**
 * Project routes addressed by project id — api-contract.md §3.
 * Mounted at `/api/projects`.
 */

const express = require('express');

const projectController = require('../controllers/project.controller');
const { updateProjectValidator, projectIdParamValidator } = require('../validators/project.validator');
const validate = require('../middlewares/validate.middleware');
const authenticate = require('../middlewares/auth.middleware');

const router = express.Router();

router.use(authenticate);

router.get('/:id', projectIdParamValidator, validate, projectController.getById);
router.patch('/:id', updateProjectValidator, validate, projectController.update);
router.delete('/:id', projectIdParamValidator, validate, projectController.remove);

module.exports = router;
