'use strict';

/**
 * Auth routes — api-contract.md §2. Mounted at `/api/auth`.
 *
 * The credential endpoints carry `authLimiter` (100 requests / 15 min per IP);
 * `/me` does not, since the frontend calls it on every page load.
 */

const express = require('express');

const authController = require('../controllers/auth.controller');
const { registerValidator, loginValidator } = require('../validators/auth.validator');
const validate = require('../middlewares/validate.middleware');
const authenticate = require('../middlewares/auth.middleware');
const { authLimiter } = require('../middlewares/rateLimiter.middleware');

const router = express.Router();

router.post('/register', authLimiter, registerValidator, validate, authController.register);
router.post('/login', authLimiter, loginValidator, validate, authController.login);
router.get('/me', authenticate, authController.me);

module.exports = router;
