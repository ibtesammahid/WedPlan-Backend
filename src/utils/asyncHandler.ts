import type { NextFunction, Request, RequestHandler, Response } from "express";

type AsyncRouteHandler<Req extends Request> = (
  req: Req,
  res: Response,
  next: NextFunction,
) => unknown;

/**
 * Wraps async route handlers so rejected promises reach the error middleware.
 * The generic keeps `AuthenticatedRequest` handlers type-safe while Express
 * still sees a normal middleware function.
 */
export function asyncHandler<Req extends Request = Request>(fn: AsyncRouteHandler<Req>): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req as Req, res, next)).catch(next);
  };
}
