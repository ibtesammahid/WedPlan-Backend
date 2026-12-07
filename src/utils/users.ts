import { ObjectId, type Document as MongoDocument, type Filter } from "mongodb";
import type { AuthUser, Database, UserDocument } from "../types.js";

type MongoFilter = Filter<MongoDocument>;

/** Build a MongoDB filter without losing the driver's expected filter type. */
function asMongoFilter(filter: Record<string, unknown>): MongoFilter {
  return filter as unknown as MongoFilter;
}

/**
 * Helpers for reading Better Auth users.
 *
 * Better Auth stores users in the "user" collection. Depending on the adapter
 * version the id is exposed as `id` and/or `_id`, so we check both.
 */

export function userIdFilter(id: string): MongoFilter {
  const filters: Record<string, unknown>[] = [{ id }, { _id: id }];
  if (ObjectId.isValid(id)) filters.push({ _id: new ObjectId(id) });
  return asMongoFilter({ $or: filters });
}

export async function findUserById(db: Database, id: unknown): Promise<UserDocument | null> {
  if (!id) return null;
  const user = await db.collection("user").findOne(userIdFilter(String(id)));
  return user as UserDocument | null;
}

/**
 * Turn a Better Auth user document into a small, safe object.
 * `date` fields can be returned as Date or ISO string, so normalise them.
 */
export function publicUser(user: UserDocument): AuthUser;
export function publicUser(user: UserDocument | null | undefined): AuthUser | null;
export function publicUser(user: UserDocument | null | undefined): AuthUser | null {
  if (!user) return null;
  return {
    id: String(user.id ?? user._id),
    name: user.name ?? "",
    email: user.email ?? "",
    image: user.image ?? "",
    role: user.role ?? "customer",
    isBlocked: Boolean(user.isBlocked),
    businessName: user.businessName ?? "",
    // Show the plan that is actually active, not an expired "premium" value.
    subscriptionPlan: isPremium(user) ? "premium" : "free",
    subscriptionExpiresAt: user.subscriptionExpiresAt
      ? new Date(user.subscriptionExpiresAt).toISOString()
      : null,
    createdAt: user.createdAt ? new Date(user.createdAt).toISOString() : null,
  };
}

/** Minimal shape needed to decide whether a vendor's premium access is active. */
export interface PlanInfo {
  subscriptionPlan?: string | null;
  subscriptionExpiresAt?: Date | string | null;
}

/** Premium is only active while the paid period has not expired. */
export function isPremium(user: PlanInfo | null | undefined): boolean {
  if (!user) return false;
  if ((user.subscriptionPlan ?? "free") !== "premium") return false;
  if (!user.subscriptionExpiresAt) return true;
  return new Date(user.subscriptionExpiresAt).getTime() > Date.now();
}

export function effectivePlan(user: PlanInfo | null | undefined): "premium" | "free" {
  return isPremium(user) ? "premium" : "free";
}

/** Fetch vendor details for a list of services/bookings in one query. */
export async function getUsersByIds(db: Database, ids: readonly unknown[]): Promise<Map<string, AuthUser>> {
  const uniqueIds = [...new Set(ids.filter(Boolean).map(String))];
  if (uniqueIds.length === 0) return new Map();

  const filters: Record<string, unknown>[] = [
    { id: { $in: uniqueIds } },
    { _id: { $in: uniqueIds } },
  ];
  const objectIds = uniqueIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  if (objectIds.length) filters.push({ _id: { $in: objectIds } });

  const users = await db.collection("user").find(asMongoFilter({ $or: filters })).toArray();
  return new Map(
    users.map((user) => {
      const doc = user as UserDocument;
      return [String(doc.id ?? doc._id), publicUser(doc)];
    }),
  );
}

/** Minimal public vendor card shown next to services. */
export interface VendorSummary {
  id: string;
  name: string;
  businessName: string;
  image: string;
  premium: boolean;
}

export function vendorSummary(user: AuthUser | null | undefined): VendorSummary {
  if (!user) return { id: "", name: "WedPlan Vendor", businessName: "", image: "", premium: false };
  return {
    id: user.id,
    name: user.name,
    businessName: user.businessName || user.name,
    image: user.image || "",
    premium: user.subscriptionPlan === "premium",
  };
}
