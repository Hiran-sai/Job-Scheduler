'use strict';

/**
 * Auth HTTP handlers — api-contract.md §2.
 * Thin by design: parse the request, call the service, wrap the envelope.
 */

const authService = require('../services/auth.service');
const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');

/** `POST /api/auth/register` → 201 `{ user, token }`. */
const register = asyncHandler(async (req, res) => {
  const { name, email, password } = req.body;
  const result = await authService.register({ name, email, password });
  sendSuccess(res, 201, result);
});

/** `POST /api/auth/login` → 200 `{ user, token }`. */
const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  const result = await authService.login({ email, password });
  sendSuccess(res, 200, result);
});

/** `GET /api/auth/me` → 200 `{ user }`. Requires a valid token. */
const me = asyncHandler(async (req, res) => {
  const user = await authService.getUserById(req.user.id);
  sendSuccess(res, 200, { user });
});

module.exports = { register, login, me };
