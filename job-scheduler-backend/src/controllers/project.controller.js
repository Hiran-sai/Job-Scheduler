'use strict';

/**
 * Project HTTP handlers — api-contract.md §3.
 */

const projectService = require('../services/project.service');
const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const { parsePagination, parseSort, buildMeta } = require('../utils/pagination');

/** Fields a client may sort the project list by. */
const SORTABLE_FIELDS = ['createdAt', 'updatedAt', 'name'];

/** `POST /api/organizations/:orgId/projects` → 201. */
const create = asyncHandler(async (req, res) => {
  const { name, description } = req.body;
  const project = await projectService.createProject(req.user.id, req.params.orgId, { name, description });
  sendSuccess(res, 201, project);
});

/** `GET /api/organizations/:orgId/projects` → 200, paginated. */
const listByOrganization = asyncHandler(async (req, res) => {
  const pagination = parsePagination(req.query);
  const orderBy = parseSort(req.query.sort, SORTABLE_FIELDS);

  const { projects, total } = await projectService.listProjectsForOrganization(req.user.id, req.params.orgId, {
    skip: pagination.skip,
    take: pagination.take,
    orderBy
  });

  sendSuccess(res, 200, projects, buildMeta(total, pagination.page, pagination.limit));
});

/** `GET /api/projects/:id` → 200. */
const getById = asyncHandler(async (req, res) => {
  const project = await projectService.getProjectById(req.user.id, req.params.id);
  sendSuccess(res, 200, project);
});

/** `PATCH /api/projects/:id` → 200. */
const update = asyncHandler(async (req, res) => {
  const { name, description } = req.body;
  const changes = {};
  if (name !== undefined) changes.name = name;
  if (description !== undefined) changes.description = description;

  const project = await projectService.updateProject(req.user.id, req.params.id, changes);
  sendSuccess(res, 200, project);
});

/** `DELETE /api/projects/:id` → 200; queues and jobs cascade (§1). */
const remove = asyncHandler(async (req, res) => {
  await projectService.deleteProject(req.user.id, req.params.id);
  sendSuccess(res, 200, { id: req.params.id, deleted: true });
});

module.exports = { create, listByOrganization, getById, update, remove };
