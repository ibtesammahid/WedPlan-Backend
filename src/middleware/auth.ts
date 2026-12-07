import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { Document as MongoDocument, Filter } from "mongodb";
import { getDb } from "../config/db.js";
import { ApiError } from "../utils/ApiError.js";
import { findUserById, isPremium, publicUser } from "../utils/users.js";
import type { AuthenticatedRequest, Role } from "../types.js";

/**
 * JWT verification middleware.
 *
 * The Next.js client gets a short-lived JWT from Better Auth (`/api/auth/token`).
 * We verify its signature against Better Auth's JWKS endpoint, then load the
 * user from MongoDB so role and blocked status are always current.
 */

const API_URL: string = process.env.API_URL || `http://localhost:${process.env.PORT || 5000}`;

const JWKS = createRemoteJWKSet(new URL(`${API_URL}/api/auth/jwks`));

function isExpiredJwt(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ERR_JWT_EXPIRED";
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : null;

    if (!token) {
      throw ApiError.unauthorized("Please sign in to continue.");
    }

    let payload: JWTPayload;
    try {
      const verified = await jwtVerify(token, JWKS, {
        issuer: API_URL,
        audience: API_URL,
      });
      payload = verified.payload;
    } catch (error) {
      const expired = isExpiredJwt(error);
      throw ApiError.unauthorized(
        expired ? "Your session has expired. Please sign in again." : "Invalid authentication token.",
      );
    }

    const db = getDb();
    const user = await findUserById(db, payload.id || payload.sub);

    if (!user) throw ApiError.unauthorized("User account no longer exists.");
    if (user.isBlocked) throw ApiError.forbidden("Your account has been blocked. Please contact support.");

    // Lazily expire premium when the paid period ends.
    if (user.subscriptionPlan === "premium" && !isPremium(user)) {
      const userFilter = { _id: user._id } as unknown as Filter<MongoDocument>;
      await db
        .collection("user")
        .updateOne(userFilter, { $set: { subscriptionPlan: "free", updatedAt: new Date() } });
    }

    const safe = publicUser({
      ...user,
      subscriptionPlan: isPremium(user) ? "premium" : "free",
    });

    (req as AuthenticatedRequest).user = safe;
    next();
  } catch (error) {
    next(error);
  }
}

/** Allow only the given roles. Must run after requireAuth. */
export function requireRole(...roles: Role[]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const user = (req as AuthenticatedRequest).user;
    if (!user) return next(ApiError.unauthorized("Please sign in to continue."));
    if (!roles.includes(user.role)) {
      return next(ApiError.forbidden("You do not have permission to perform this action."));
    }
    next();
  };
}
