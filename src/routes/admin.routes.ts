import express from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { asyncHandler } from "../utils/asyncHandler";
import { ApiError } from "../utils/ApiError";
import { requireAuth, requireRole } from "../middleware/auth";
import { getDb } from "../config/db";
import { findUserById, getUsersByIds, publicUser } from "../utils/users";
import { Service, SERVICE_CATEGORIES } from "../models/Service";
import { Booking } from "../models/Booking";
import { Transaction } from "../models/Transaction";
import { serializeService, serializeTransaction } from "../utils/serialize";
import { serviceStatusSchema } from "../utils/validators";
import type { Model, QueryFilter } from "mongoose";
import type { Document, Filter } from "mongodb";
import type { AuthUser, AuthenticatedRequest, Role, ServiceStatus } from "../types";

const router = express.Router();

// Every route below is admin-only, on the server (not just the UI).
router.use(requireAuth, requireRole("admin"));

type ServiceRaw = typeof Service extends Model<infer Raw> ? Raw : never;
type ServiceFilter = QueryFilter<ServiceRaw>;
type ServiceCategory = (typeof SERVICE_CATEGORIES)[number];

const ROLES: readonly Role[] = ["admin", "vendor", "customer"];
const SERVICE_STATUSES: readonly ServiceStatus[] = ["pending", "approved", "rejected"];

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const queryString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const isRole = (value: string): value is Role => (ROLES as readonly string[]).includes(value);

const isServiceStatus = (value: string): value is ServiceStatus =>
  (SERVICE_STATUSES as readonly string[]).includes(value);

const isServiceCategory = (value: unknown): value is ServiceCategory =>
  typeof value === "string" && SERVICE_CATEGORIES.includes(value as ServiceCategory);

/** GET /api/admin/stats — numbers for the overview cards. */
router.get(
  "/stats",
  asyncHandler(async (_req, res) => {
    const db = getDb();

    const [
      totalUsers,
      totalVendors,
      totalCustomers,
      totalServices,
      pendingServices,
      totalTransactions,
      revenue,
    ] = await Promise.all([
      db.collection("user").countDocuments(),
      db.collection("user").countDocuments({ role: "vendor" }),
      db.collection("user").countDocuments({ role: "customer" }),
      Service.countDocuments(),
      Service.countDocuments({ status: "pending" }),
      Transaction.countDocuments(),
      Transaction.aggregate<{ _id: null; total: number }>([
        { $match: { status: "success" } },
        { $group: { _id: null, total: { $sum: "$amount" } } },
      ]),
    ]);

    res.json({
      success: true,
      data: {
        totalUsers,
        totalVendors,
        totalCustomers,
        totalServices,
        pendingServices,
        totalTransactions,
        totalRevenue: revenue[0]?.total ?? 0,
      },
    });
  }),
);

/** GET /api/admin/users?search=&role=&page=&limit= */
router.get(
  "/users",
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    const db = getDb();
    const search = queryString(req.query.search);
    const role = queryString(req.query.role);
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

    const filter: Filter<Document> = {};
    if (role && isRole(role)) filter.role = role;
    if (search?.trim()) {
      const regex = { $regex: escapeRegex(search.trim()), $options: "i" };
      filter.$or = [{ name: regex }, { email: regex }];
    }

    const [total, users] = await Promise.all([
      db.collection("user").countDocuments(filter),
      db
        .collection("user")
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
    ]);

    res.json({
      success: true,
      data: users.map(publicUser),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  }),
);

/** GET /api/admin/users/:id — user details plus simple activity counts. */
router.get(
  "/users/:id",
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    const db = getDb();
    const user = await findUserById(db, req.params.id);
    if (!user) throw ApiError.notFound("User not found.");

    const safe = publicUser(user) as AuthUser;
    const [services, bookings] = await Promise.all([
      safe.role === "vendor" ? Service.countDocuments({ vendorId: safe.id }) : 0,
      safe.role === "customer"
        ? Booking.countDocuments({ customerId: safe.id })
        : Booking.countDocuments({ vendorId: safe.id }),
    ]);

    res.json({ success: true, data: { ...safe, serviceCount: services, bookingCount: bookings } });
  }),
);

const blockSchema = z.object({ isBlocked: z.boolean() });

/** PATCH /api/admin/users/:id/block */
router.patch(
  "/users/:id/block",
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    const { isBlocked } = blockSchema.parse(req.body);
    const db = getDb();
    const user = await findUserById(db, req.params.id);

    if (!user) throw ApiError.notFound("User not found.");
    if (String(user.id ?? user._id) === req.user.id) {
      throw ApiError.badRequest("You cannot block your own account.");
    }
    if (user.role === "admin") {
      throw ApiError.forbidden("Admin accounts cannot be blocked.");
    }

    const userFilter = { _id: user._id } as Filter<Document>;
    await db
      .collection("user")
      .updateOne(userFilter, { $set: { isBlocked, updatedAt: new Date() } });

    const updated = await findUserById(db, req.params.id);
    res.json({
      success: true,
      message: isBlocked ? "User blocked." : "User unblocked.",
      data: publicUser(updated),
    });
  }),
);

/** GET /api/admin/services?search=&status=&category=&page=&limit= */
router.get(
  "/services",
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    const search = queryString(req.query.search);
    const status = queryString(req.query.status);
    const category = queryString(req.query.category);
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

    const filter: ServiceFilter = {};
    if (search?.trim()) {
      filter.serviceName = { $regex: escapeRegex(search.trim()), $options: "i" };
    }
    if (status && isServiceStatus(status)) filter.status = status;
    if (isServiceCategory(category)) filter.category = category;

    const [total, services] = await Promise.all([
      Service.countDocuments(filter),
      Service.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
    ]);

    const vendors = await getUsersByIds(
      getDb(),
      services.map((service) => service.vendorId),
    );

    res.json({
      success: true,
      data: services.map((service) =>
        serializeService(service, vendors.get(String(service.vendorId)) ?? null),
      ),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  }),
);

/** PATCH /api/admin/services/:id/status — approve, reject or reset a service. */
router.patch(
  "/services/:id/status",
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw ApiError.notFound("Service not found.");

    const body = serviceStatusSchema.parse(req.body);
    const service = await Service.findById(req.params.id);
    if (!service) throw ApiError.notFound("Service not found.");

    service.status = body.status;
    service.rejectionReason = body.status === "rejected" ? body.rejectionReason || "Not approved." : "";
    await service.save();

    const vendors = await getUsersByIds(getDb(), [service.vendorId]);
    res.json({
      success: true,
      message: `Service ${body.status}.`,
      data: serializeService(service, vendors.get(String(service.vendorId)) ?? null),
    });
  }),
);

/** DELETE /api/admin/services/:id */
router.delete(
  "/services/:id",
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw ApiError.notFound("Service not found.");

    const service = await Service.findById(req.params.id);
    if (!service) throw ApiError.notFound("Service not found.");

    await service.deleteOne();
    res.json({ success: true, message: "Service removed from the platform." });
  }),
);

/** GET /api/admin/transactions — payment history, read-only. */
router.get(
  "/transactions",
  asyncHandler(async (_req, res) => {
    const transactions = await Transaction.find().sort({ createdAt: -1 });
    const vendors = await getUsersByIds(
      getDb(),
      transactions.map((transaction) => transaction.vendorId),
    );

    res.json({
      success: true,
      data: transactions.map((transaction) =>
        serializeTransaction(transaction, vendors.get(String(transaction.vendorId)) ?? null),
      ),
    });
  }),
);

export default router;
