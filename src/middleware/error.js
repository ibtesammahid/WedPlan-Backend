import { ApiError } from "../utils/ApiError.js";

export function notFoundHandler(req, _res, next) {
  next(ApiError.notFound(`Route ${req.method} ${req.originalUrl} not found`));
}

export function errorHandler(error, _req, res, _next) {
  let statusCode = error.statusCode ?? 500;
  let message = error.message ?? "Internal server error";
  let details = error.details;

  // Zod validation errors
  if (error.name === "ZodError") {
    statusCode = 400;
    details = error.issues?.map((issue) => issue.message);
    message = details?.[0] ?? "Validation failed";
  }

  // Mongoose validation
  if (error.name === "ValidationError") {
    statusCode = 400;
    message = "Validation failed";
    details = Object.values(error.errors).map((item) => item.message);
  }

  if (error.name === "CastError") {
    statusCode = 400;
    message = `Invalid ${error.path}`;
  }

  if (error.code === 11000) {
    statusCode = 409;
    const field = Object.keys(error.keyValue ?? {})[0];
    message = field ? `That ${field} is already in use` : "Duplicate value";
  }

  if (error.type === "entity.parse.failed") {
    statusCode = 400;
    message = "Malformed JSON body";
  }

  // Multer file upload errors
  if (error.name === "MulterError") {
    statusCode = 400;
    message =
      error.code === "LIMIT_FILE_SIZE"
        ? "Image is too large. Maximum size is 5 MB."
        : `Upload failed: ${error.message}`;
  }

  if (statusCode >= 500) {
    console.error(error);
  }

  res.status(statusCode).json({
    success: false,
    message,
    ...(details ? { details } : {}),
    ...(process.env.NODE_ENV === "development" && statusCode >= 500 ? { stack: error.stack } : {}),
  });
}
