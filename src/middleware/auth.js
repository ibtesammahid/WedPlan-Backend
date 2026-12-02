import { createRemoteJWKSet, jwtVerify } from "jose";
import { getDb } from "../config/db.js";
import { ApiError } from "../utils/ApiError.js";
import { findUserById, isPremium, publicUser } from "../utils/users.js";

/**
 * JWT verification middleware.
 *
 * The Next.js client gets a short-lived JWT from Better Auth (`/api/auth/token`).
 * We verify its signature against Better Auth's JWKS endpoint, then load the
 * user from MongoDB so role and blocked status are always current.
 */

const API_URL = process.env.API_URL || `http://localhost:${process.env.PORT || 5000}`;

const JWKS = createRemoteJWKSet(new URL(`${API_URL}/api/auth/jwks`));

export async function requireAuth(req, _res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : null;

    if (!token) {
      throw ApiError.unauthorized("Please sign in to continue.");
    }

    let payload;
    try {
      const verified = await jwtVerify(token, JWKS, {
        issuer: API_URL,
        audience: API_URL,
      });
      payload = verified.payload;
    } catch (error) {
      const expired = error?.code === "ERR_JWT_EXPIRED";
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
      await db
        .collection("user")
        .updateOne({ _id: user._id }, { $set: { subscriptionPlan: "free", updatedAt: new Date() } });
    }

    const safe = publicUser({
      ...user,
      subscriptionPlan: isPremium(user) ? "premium" : "free",
    });

    req.user = safe;
    next();
  } catch (error) {
    next(error);
  }
}

/** Allow only the given roles. Must run after requireAuth. */
export function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(ApiError.unauthorized("Please sign in to continue."));
    if (!roles.includes(req.user.role)) {
      return next(ApiError.forbidden("You do not have permission to perform this action."));
    }
    next();
  };
}
