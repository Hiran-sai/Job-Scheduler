'use strict';

/**
 * Organization HTTP handlers — api-contract.md §3.
 */

const organizationService = require('../services/organization.service');
const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const { parsePagination, buildMeta } = require('../utils/pagination');

/** `POST /api/organizations` → 201, creator becomes the owner member. */
const create = asyncHandler(async (req, res) => {
  const organization = await organizationService.createOrganization(req.user.id, { name: req.body.name });
  sendSuccess(res, 201, organization);
});

/** `GET /api/organizations` → 200, paginated, organizations the caller belongs to. */
const list = asyncHandler(async (req, res) => {
  const pagination = parsePagination(req.query);

  const { organizations, total } = await organizationService.listOrganizationsForUser(req.user.id, {
    skip: pagination.skip,
    take: pagination.take
  });

  sendSuccess(res, 200, organizations, buildMeta(total, pagination.page, pagination.limit));
});

module.exports = { create, list };
