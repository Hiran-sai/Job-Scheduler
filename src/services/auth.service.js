'use strict';

/**
 * Auth business logic — api-contract.md §2.
 *
 * `password_hash` never leaves this module: every read selects an explicit
 * field list (`USER_PUBLIC_SELECT`), and the one query that must read the hash
 * (login) destructures it away before returning. Controllers therefore cannot
 * leak it even by accident.
 */

const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const prisma = require('../config/db');
const env = require('../config/env');
const ApiError = require('../utils/ApiError');

/** bcrypt work factor. */
const BCRYPT_COST = 12;

/** The only user fields any response may contain. */
const USER_PUBLIC_SELECT = Object.freeze({ id: true, name: true, email: true, createdAt: true });

/**
 * A real bcrypt hash of a value nobody knows, compared against when the email
 * is unknown so login costs the same whether or not the account exists —
 * otherwise response timing reveals which emails are registered.
 */
const DUMMY_HASH = '$2b$12$ou7F/n7oHECdjxZkBxOfR.FVFOGGJPSqF8U6r5z4w6hDAxBwiC1Ke';

/**
 * Issues a JWT for a user. Payload matches §0: `{ sub, email, iat, exp }`.
 *
 * @param {{id: string, email: string}} user - The authenticated user.
 * @returns {string} A signed token, expiring per `JWT_EXPIRES_IN` (default 7d).
 */
function signToken(user) {
  return jwt.sign({ sub: user.id, email: user.email }, env.jwt.secret, { expiresIn: env.jwt.expiresIn });
}

/**
 * Registers a new account.
 *
 * @param {object} input - Registration input.
 * @param {string} input.name - Display name.
 * @param {string} input.email - Unique email address.
 * @param {string} input.password - Plain-text password, hashed here.
 * @returns {Promise<{user: object, token: string}>} The public user and a fresh token.
 * @throws {ApiError} 409 when the email is already registered.
 */
async function register({ name, email, password }) {
  const passwordHash = await bcrypt.hash(password, BCRYPT_COST);

  try {
    const user = await prisma.user.create({
      data: { name, email, passwordHash },
      select: USER_PUBLIC_SELECT
    });
    return { user, token: signToken(user) };
  } catch (err) {
    // P2002 = unique constraint violation; relying on it rather than a
    // check-then-insert closes the race between two concurrent registrations.
    if (err.code === 'P2002') {
      throw ApiError.conflict('An account with this email already exists');
    }
    throw err;
  }
}

/**
 * Authenticates an email/password pair.
 *
 * @param {object} input - Login input.
 * @param {string} input.email - Registered email address.
 * @param {string} input.password - Plain-text password.
 * @returns {Promise<{user: object, token: string}>} The public user and a fresh token.
 * @throws {ApiError} 401 when the email is unknown or the password is wrong.
 */
async function login({ email, password }) {
  const record = await prisma.user.findUnique({
    where: { email },
    select: { ...USER_PUBLIC_SELECT, passwordHash: true }
  });

  const matches = await bcrypt.compare(password, record ? record.passwordHash : DUMMY_HASH);

  // One message for both failure modes: never confirm which emails exist.
  if (!record || !matches) {
    throw ApiError.unauthorized('Invalid email or password');
  }

  const { passwordHash, ...user } = record;
  return { user, token: signToken(user) };
}

/**
 * Loads the account behind a verified token — `GET /api/auth/me`.
 *
 * @param {string} userId - `req.user.id`, from the JWT `sub` claim.
 * @returns {Promise<object>} The public user.
 * @throws {ApiError} 401 when the account no longer exists.
 */
async function getUserById(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: USER_PUBLIC_SELECT });

  if (!user) {
    throw ApiError.unauthorized('Account no longer exists');
  }

  return user;
}

module.exports = { register, login, getUserById, signToken, USER_PUBLIC_SELECT, BCRYPT_COST };
