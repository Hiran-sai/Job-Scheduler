'use strict';

/**
 * Response envelope helpers — api-contract.md §0.
 *
 * Every route in this service answers with one of these two shapes, so the
 * frontend can unwrap responses without special-casing individual endpoints.
 */

/**
 * Builds a success envelope.
 *
 * @param {*} [data=null] - Payload for the `data` field.
 * @param {object} [meta] - Pagination meta; omitted entirely when not supplied.
 * @param {number} meta.page - Current page number (1-indexed).
 * @param {number} meta.limit - Page size.
 * @param {number} meta.total - Total matching records.
 * @param {number} meta.totalPages - Total number of pages.
 * @returns {{success: true, data: *, meta?: object}} The envelope.
 */
function success(data = null, meta) {
  const envelope = { success: true, data };
  if (meta !== undefined && meta !== null) {
    envelope.meta = meta;
  }
  return envelope;
}

/**
 * Builds an error envelope.
 *
 * @param {string} code - Machine-readable code, e.g. `VALIDATION_ERROR`.
 * @param {string} message - Human-readable description.
 * @param {Array<{field: string, message: string}>} [details] - Field-level errors.
 * @returns {{success: false, error: {code: string, message: string, details?: Array}}} The envelope.
 */
function error(code, message, details) {
  const payload = { code, message };
  if (details !== undefined && details !== null) {
    payload.details = details;
  }
  return { success: false, error: payload };
}

/**
 * Sends a success envelope with an explicit status code.
 *
 * @param {import('express').Response} res - Express response.
 * @param {number} [statusCode=200] - HTTP status to send.
 * @param {*} [data=null] - Payload for the `data` field.
 * @param {object} [meta] - Pagination meta.
 * @returns {import('express').Response} The response, for chaining.
 */
function sendSuccess(res, statusCode = 200, data = null, meta) {
  return res.status(statusCode).json(success(data, meta));
}

module.exports = { success, error, sendSuccess };
