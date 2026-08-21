'use strict';

/**
 * Pagination and sorting helpers for list endpoints — api-contract.md §0.
 *
 * Query shape: `?page=1&limit=20&sort=-createdAt`
 * A leading `-` on `sort` means descending.
 */

const env = require('../config/env');
const ApiError = require('./ApiError');

/**
 * Reads a query value as a positive integer, falling back when absent.
 *
 * @param {string} name - Query parameter name, used in the error message.
 * @param {*} rawValue - Raw query value.
 * @param {number} fallback - Value used when the parameter is absent.
 * @returns {number} The parsed integer.
 * @throws {ApiError} 400 when present but not a positive integer.
 */
function readPositiveInt(name, rawValue, fallback) {
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
    return fallback;
  }
  const parsed = Number(rawValue);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw ApiError.badRequest(`Invalid ${name} parameter`, [
      { field: name, message: `${name} must be a positive integer` }
    ]);
  }
  return parsed;
}

/**
 * Parses `page` and `limit` into Prisma-ready `skip`/`take` values.
 *
 * `limit` is clamped to `PAGINATION_MAX_LIMIT` so a client cannot ask for the
 * whole table in one request.
 *
 * @param {object} [query={}] - `req.query`.
 * @param {string|number} [query.page] - 1-indexed page number.
 * @param {string|number} [query.limit] - Page size.
 * @returns {{page: number, limit: number, skip: number, take: number}} Parsed values.
 * @throws {ApiError} 400 when `page` or `limit` is malformed.
 */
function parsePagination(query = {}) {
  const page = readPositiveInt('page', query.page, 1);
  const requestedLimit = readPositiveInt('limit', query.limit, env.pagination.defaultLimit);
  const limit = Math.min(requestedLimit, env.pagination.maxLimit);

  return { page, limit, skip: (page - 1) * limit, take: limit };
}

/**
 * Parses a `sort` parameter into a Prisma `orderBy` object.
 *
 * @param {string|undefined} rawSort - e.g. `-createdAt` or `name`.
 * @param {string[]} allowedFields - Whitelist of sortable field names.
 * @param {object} [fallback={createdAt: 'desc'}] - Used when `rawSort` is absent.
 * @returns {object} A Prisma `orderBy` object, e.g. `{ createdAt: 'desc' }`.
 * @throws {ApiError} 400 when the requested field is not sortable.
 */
function parseSort(rawSort, allowedFields, fallback = { createdAt: 'desc' }) {
  if (!rawSort || String(rawSort).trim() === '') {
    return fallback;
  }

  const raw = String(rawSort).trim();
  const direction = raw.startsWith('-') ? 'desc' : 'asc';
  const field = raw.replace(/^[-+]/, '');

  if (!allowedFields.includes(field)) {
    throw ApiError.badRequest(`Cannot sort by "${field}"`, [
      { field: 'sort', message: `Sortable fields: ${allowedFields.join(', ')}` }
    ]);
  }

  return { [field]: direction };
}

/**
 * Builds the `meta` block that accompanies a paginated list response
 * (api-contract.md §0), for use as `success(data, buildMeta(total, page, limit))`.
 *
 * @param {number} total - Total number of matching records.
 * @param {number} page - Current page number, from {@link parsePagination}.
 * @param {number} limit - Page size, from {@link parsePagination}.
 * @returns {{page: number, limit: number, total: number, totalPages: number}} Meta block.
 */
function buildMeta(total, page, limit) {
  return {
    page,
    limit,
    total,
    totalPages: limit > 0 ? Math.ceil(total / limit) : 0
  };
}

module.exports = { parsePagination, parseSort, buildMeta };
