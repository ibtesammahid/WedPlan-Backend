import express from "express";
import mongoose from "mongoose";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/ApiError.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { Service, SERVICE_CATEGORIES } from "../models/Service.js";
import { getDb } from "../config/db.js";
import { getUsersByIds } from "../utils/users.js";
import { serializeService } from "../utils/serialize.js";
import { serviceBodySchema, serviceUpdateSchema } from "../utils/validators.js";
import { isPremium } from "../utils/users.js";

const router = express.Router();

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function attachVendors(services) {
  const db = getDb();
  const vendorMap = await getUsersByIds(
    db,
    services.map((service) => service.vendorId),
  );
  return services.map((service) => serializeService(service, vendorMap.get(String(service.vendorId))));
}

/**
 * GET /api/services
 * Public list of approved + active services with search, filter and sort.
 */
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const { search, category, location, sort = "newest" } = req.query;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 12));

    const filter = { status: "approved", isActive: true };

    if (search?.trim()) {
      filter.serviceName = { $regex: escapeRegex(search.trim()), $options: "i" };
    }
    if (category && SERVICE_CATEGORIES.includes(category)) {
      filter.category = category;
    }
    if (location?.trim()) {
      filter.location = { $regex: escapeRegex(location.trim()), $options: "i" };
    }

    const sortOptions =
      sort === "price_asc"
        ? { price: 1 }
        : sort === "price_desc"
          ? { price: -1 }
          : { createdAt: -1 };

    const [total, services] = await Promise.all([
      Service.countDocuments(filter),
      Service.find(filter)
        .sort(sortOptions)
        .skip((page - 1) * limit)
        .limit(limit),
    ]);

    res.json({
      success: true,
      data: await attachVendors(services),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  }),
);

/**
 * GET /api/services/mine
 * Every service owned by the signed-in vendor (including pending/rejected).
 */
router.get(
  "/mine",
  requireAuth,
  requireRole("vendor"),
  asyncHandler(async (req, res) => {
    const services = await Service.find({ vendorId: req.user.id }).sort({ createdAt: -1 });
    res.json({ success: true, data: await attachVendors(services) });
  }),
);

/**
 * GET /api/services/:id
 * Private details route. Owners and admins can also see unapproved services.
 */
router.get(
  "/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      throw ApiError.notFound("That wedding service could not be found.");
    }

    const service = await Service.findById(req.params.id);
    if (!service) throw ApiError.notFound("That wedding service could not be found.");

    const isOwner = String(service.vendorId) === req.user.id;
    const isAdmin = req.user.role === "admin";
    const isPublic = service.status === "approved" && service.isActive;

    if (!isPublic && !isOwner && !isAdmin) {
      throw ApiError.notFound("That wedding service is not available.");
    }

    const [data] = await attachVendors([service]);
    res.json({ success: true, data });
  }),
);

/**
 * POST /api/services
 * Vendors publish a new service. It stays "pending" until an admin approves it.
 */
router.post(
  "/",
  requireAuth,
  requireRole("vendor"),
  asyncHandler(async (req, res) => {
    const body = serviceBodySchema.parse(req.body);

    // Free plan: at most 3 active (pending or approved) services.
    if (!isPremium(req.user)) {
      const activeCount = await Service.countDocuments({
        vendorId: req.user.id,
        status: { $in: ["pending", "approved"] },
        isActive: true,
      });

      if (activeCount >= 3) {
        throw ApiError.forbidden(
          "Your free plan allows up to 3 active services. Upgrade to Premium to publish more.",
        );
      }
    }

    const service = await Service.create({
      ...body,
      vendorId: req.user.id,
      status: "pending",
      isActive: true,
    });

    const [data] = await attachVendors([service]);
    res.status(201).json({ success: true, message: "Service submitted for review.", data });
  }),
);

/** PATCH /api/services/:id — vendor updates their own service. */
router.patch(
  "/:id",
  requireAuth,
  requireRole("vendor"),
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      throw ApiError.notFound("Service not found.");
    }

    const service = await Service.findById(req.params.id);
    if (!service) throw ApiError.notFound("Service not found.");
    if (String(service.vendorId) !== req.user.id) {
      throw ApiError.forbidden("You can only edit your own services.");
    }

    const body = serviceUpdateSchema.parse(req.body);

    // Re-activating a service counts towards the free-plan limit.
    if (service.isActive === false && body.isActive === true && !isPremium(req.user)) {
      const activeCount = await Service.countDocuments({
        vendorId: req.user.id,
        status: { $in: ["pending", "approved"] },
        isActive: true,
        _id: { $ne: service._id },
      });
      if (activeCount >= 3) {
        throw ApiError.forbidden(
          "Your free plan allows up to 3 active services. Upgrade to Premium to activate more.",
        );
      }
    }

    Object.assign(service, body);
    await service.save();

    const [data] = await attachVendors([service]);
    res.json({ success: true, message: "Service updated.", data });
  }),
);

/** DELETE /api/services/:id — vendor removes their own service. */
router.delete(
  "/:id",
  requireAuth,
  requireRole("vendor"),
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      throw ApiError.notFound("Service not found.");
    }

    const service = await Service.findById(req.params.id);
    if (!service) throw ApiError.notFound("Service not found.");
    if (String(service.vendorId) !== req.user.id) {
      throw ApiError.forbidden("You can only delete your own services.");
    }

    await service.deleteOne();
    res.json({ success: true, message: "Service deleted." });
  }),
);

export default router;
