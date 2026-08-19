'use strict';

/**
 * Removes try/catch boilerplate from async route handlers.
 *
 * Wrapping a handler forwards any rejection to `next()`, where the central
 * error middleware turns it into an error envelope. Express 5 also forwards
 * rejections on its own, but wrapping keeps that behaviour explicit at every
 * call site and independent of the Express major version.
 *
 * @example
 * router.get('/:id', asyncHandler(async (req, res) => {
 *   const queue = await queueService.getById(req.params.id);
 *   if (!queue) throw ApiError.notFound('Queue not found');
 *   res.json(success(queue));
 * }));
 *
 * @param {(req: import('express').Request, res: import('express').Response, next: import('express').NextFunction) => Promise<*>} handler
 *   The async route handler to wrap.
 * @returns {import('express').RequestHandler} A handler that never leaves a rejection unhandled.
 */
function asyncHandler(handler) {
  return function wrappedHandler(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

module.exports = asyncHandler;
