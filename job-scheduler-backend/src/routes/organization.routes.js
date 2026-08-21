'use strict';

/**
 * Organization routes — api-contract.md §3. Mounted at `/api/organizations`.
 *
 * The nested project routes live here because their path is org-scoped;
 * project routes addressed by project id live in `project.routes.js`.
 */

const express = require('express');

const organizationController = require('../controllers/organization.controller');
const projectController = require('../controllers/project.controller');
const { createOrganizationValidator, orgIdParamValidator } = require('../validators/organization.validator');
const { createProjectValidator } = require('../validators/project.validator');
const validate = require('../middlewares/validate.middleware');
const authenticate = require('../middlewares/auth.middleware');

const router = express.Router();

// Every organization route requires a signed-in user.
router.use(authenticate);

router.post('/', createOrganizationValidator, validate, organizationController.create);
router.get('/', organizationController.list);

router.post('/:orgId/projects', createProjectValidator, validate, projectController.create);
router.get('/:orgId/projects', orgIdParamValidator, validate, projectController.listByOrganization);

module.exports = router;
