'use strict';

/**
 * Organization HTTP handlers — api-contract.md §3.
 */

const organizationService = require('../services/organization.service');
const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');

/** `POST /api/organizations` → 201, creator becomes the owner member. */
const create = asyncHandler(async (req, res) => {
  const organization = await organizationService.createOrganization(req.user.id, { name: req.body.name });
  sendSuccess(res, 201, organization);
});

/** `GET /api/organizations` → 200, organizations the caller belongs to. */
const list = asyncHandler(async (req, res) => {
  const organizations = await organizationService.listOrganizationsForUser(req.user.id);
  sendSuccess(res, 200, organizations);
});

module.exports = { create, list };
