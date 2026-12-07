import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from "express";
import { ApiError } from "../utils/ApiError.js";

interface ErrorLike {
  name?: string;
  message?: string;
  statusCode?: number;
  details?: unknown;
  code?: string | number;
  issues?: Array<{ message: string }>;
  errors?: Record<string, { message: string }>;
  path?: string;
  keyValue?: Record<string, unknown> | null;
  type?: string;
  stack?: string;
}

function toErrorLike(error: unknown): ErrorLike {
  if (typeof error === "object" && error !== null) return error as ErrorLike;
  return {};
}

export const notFoundHandler: RequestHandler = (req: Request, _res: Response, next: NextFunction): void => {
  next(ApiError.notFound(`Route ${req.method} ${req.originalUrl} not found`));
};

export const errorHandler: ErrorRequestHandler = (
  error: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void => {
  const err = toErrorLike(error);

  let statusCode = err.statusCode ?? 500;
  let message = err.message ?? "Internal server error";
  let details = err.details;

  // Zod validation errors
  if (err.name === "ZodError") {
    statusCode = 400;
    details = err.issues?.map((issue) => issue.message);
    message = (details as string[] | undefined)?.[0] ?? "Validation failed";
  }

  // Mongoose validation
  if (err.name === "ValidationError") {
    statusCode = 400;
    message = "Validation failed";
    details = Object.values(err.errors ?? {}).map((item) => item.message);
  }

  if (err.name === "CastError") {
    statusCode = 400;
    message = `Invalid ${err.path}`;
  }

  if (err.code === 11000) {
    statusCode = 409;
    const field = Object.keys(err.keyValue ?? {})[0];
    message = field ? `That ${field} is already in use` : "Duplicate value";
  }

  if (err.type === "entity.parse.failed") {
    statusCode = 400;
    message = "Malformed JSON body";
  }

  // Multer file upload errors
  if (err.name === "MulterError") {
    statusCode = 400;
    message =
      err.code === "LIMIT_FILE_SIZE"
        ? "Image is too large. Maximum size is 5 MB."
        : `Upload failed: ${err.message}`;
  }

  if (statusCode >= 500) {
    console.error(error);
  }

  res.status(statusCode).json({
    success: false,
    message,
    ...(details ? { details } : {}),
    ...(process.env.NODE_ENV === "development" && statusCode >= 500 ? { stack: err.stack } : {}),
  });
};
