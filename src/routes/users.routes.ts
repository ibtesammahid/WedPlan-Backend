import express from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { requireAuth } from "../middleware/auth";
import { getDb } from "../config/db";
import { findUserById, publicUser, userIdFilter } from "../utils/users";
import { profileSchema } from "../utils/validators";
import type { AuthenticatedRequest, UserDocument } from "../types";

const router = express.Router();

/** GET /api/users/me — fresh profile for the signed-in user. */
router.get(
  "/me",
  requireAuth,
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    res.json({ success: true, data: req.user });
  }),
);

/**
 * PATCH /api/users/me
 * Only name, image and businessName can change. Role, plan and blocked
 * status are deliberately ignored even if the client sends them.
 */
router.patch(
  "/me",
  requireAuth,
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    const body = profileSchema.parse(req.body);
    const db = getDb();

    const updates: Partial<UserDocument> = {};
    if (body.name !== undefined) updates.name = body.name;
    if (body.image !== undefined) updates.image = body.image;
    if (body.businessName !== undefined) updates.businessName = body.businessName;

    if (Object.keys(updates).length === 0) {
      res.json({ success: true, message: "Nothing to update.", data: req.user });
      return;
    }

    updates.updatedAt = new Date();

    await db.collection("user").updateOne(userIdFilter(req.user.id), { $set: updates });

    const user = await findUserById(db, req.user.id);
    res.json({ success: true, message: "Profile updated.", data: publicUser(user) });
  }),
);

export default router;
