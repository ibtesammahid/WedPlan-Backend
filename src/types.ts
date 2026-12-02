import type { Request } from "express";
import type { Db } from "mongodb";

/** Roles used by the server-side guards. Never trust a role sent by the client. */
export type Role = "customer" | "vendor" | "admin";
export type SubscriptionPlan = "free" | "premium";
export type ServiceStatus = "pending" | "approved" | "rejected";
export type BookingStatus = "pending" | "accepted" | "rejected" | "cancelled";
export type TransactionStatus = "pending" | "success" | "failed" | "expired";

/** A safe user object attached to `req.user` after JWT verification. */
export interface AuthUser {
  id: string;
  name: string;
  email: string;
  image: string;
  role: Role;
  isBlocked: boolean;
  businessName: string;
  subscriptionPlan: SubscriptionPlan;
  subscriptionExpiresAt: string | null;
  createdAt: string | null;
}

/** Request after `requireAuth` has run. */
export interface AuthenticatedRequest extends Request {
  user: AuthUser;
}

/** Shape of a Better Auth document in the MongoDB `user` collection. */
export interface UserDocument {
  _id?: unknown;
  id?: string;
  name?: string;
  email?: string;
  image?: string | null;
  role?: Role;
  isBlocked?: boolean;
  businessName?: string | null;
  subscriptionPlan?: SubscriptionPlan;
  subscriptionExpiresAt?: Date | string | null;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
  [key: string]: unknown;
}

export interface DatabaseRecord {
  _id?: unknown;
  id?: string;
  [key: string]: unknown;
}

export type Database = Db;
