import { ObjectId } from "mongodb";

/**
 * Helpers for reading Better Auth users.
 *
 * Better Auth stores users in the "user" collection. Depending on the adapter
 * version the id is exposed as `id` and/or `_id`, so we check both.
 */

export function userIdFilter(id) {
  const filters = [{ id }, { _id: id }];
  if (ObjectId.isValid(id)) filters.push({ _id: new ObjectId(id) });
  return { $or: filters };
}

export async function findUserById(db, id) {
  if (!id) return null;
  return db.collection("user").findOne(userIdFilter(String(id)));
}

/**
 * Turn a Better Auth user document into a small, safe object.
 * `date` fields can be returned as Date or ISO string, so normalise them.
 */
export function publicUser(user) {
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

/** Premium is only active while the paid period has not expired. */
export function isPremium(user) {
  if (!user) return false;
  if ((user.subscriptionPlan ?? "free") !== "premium") return false;
  if (!user.subscriptionExpiresAt) return true;
  return new Date(user.subscriptionExpiresAt).getTime() > Date.now();
}

export function effectivePlan(user) {
  return isPremium(user) ? "premium" : "free";
}

/** Fetch vendor details for a list of services/bookings in one query. */
export async function getUsersByIds(db, ids) {
  const uniqueIds = [...new Set(ids.filter(Boolean).map(String))];
  if (uniqueIds.length === 0) return new Map();

  const filters = [{ id: { $in: uniqueIds } }, { _id: { $in: uniqueIds } }];
  const objectIds = uniqueIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  if (objectIds.length) filters.push({ _id: { $in: objectIds } });

  const users = await db.collection("user").find({ $or: filters }).toArray();
  return new Map(users.map((user) => [String(user.id ?? user._id), publicUser(user)]));
}

/** Minimal public vendor card shown next to services. */
export function vendorSummary(user) {
  if (!user) return { id: "", name: "WedPlan Vendor", businessName: "", image: "", premium: false };
  return {
    id: user.id,
    name: user.name,
    businessName: user.businessName || user.name,
    image: user.image || "",
    premium: user.subscriptionPlan === "premium",
  };
}
