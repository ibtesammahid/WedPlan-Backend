import express from "express";
import mongoose from "mongoose";
import { asyncHandler } from "../utils/asyncHandler";
import { ApiError } from "../utils/ApiError";
import { requireAuth, requireRole } from "../middleware/auth";
import { Booking } from "../models/Booking";
import { Service } from "../models/Service";
import { getDb } from "../config/db";
import { getUsersByIds } from "../utils/users";
import { serializeBooking } from "../utils/serialize";
import { bookingBodySchema, bookingStatusSchema } from "../utils/validators";
import type { AuthenticatedRequest } from "../types";

const router = express.Router();

type BookingDocument = Awaited<ReturnType<typeof Booking.find>>[number];

/** Add service, vendor and customer details to booking documents. */
async function enrichBookings(bookings: BookingDocument[]) {
  if (bookings.length === 0) return [];

  const db = getDb();
  const serviceIds = bookings.map((booking) => booking.serviceId).filter(Boolean);
  const services = await Service.find({ _id: { $in: serviceIds } });

  const userIds = [
    ...services.map((service) => service.vendorId),
    ...bookings.map((booking) => booking.customerId),
  ];
  const users = await getUsersByIds(db, userIds);
  const serviceMap = new Map(services.map((service) => [String(service._id), service]));

  return bookings.map((booking) => {
    const service = serviceMap.get(String(booking.serviceId)) ?? null;
    return serializeBooking(booking, {
      service,
      vendor: service ? users.get(String(service.vendorId)) ?? null : null,
      customer: users.get(String(booking.customerId)) ?? null,
    });
  });
}

/**
 * POST /api/bookings
 * Customers request a booking for an approved service.
 */
router.post(
  "/",
  requireAuth,
  requireRole("customer"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    const body = bookingBodySchema.parse(req.body);

    if (!mongoose.isValidObjectId(body.serviceId)) {
      throw ApiError.notFound("Service not found.");
    }

    const service = await Service.findById(body.serviceId);
    if (!service || service.status !== "approved" || !service.isActive) {
      throw ApiError.badRequest("This service is not available for booking.");
    }

    // Vendors cannot book their own service (also guarded by the customer role).
    if (String(service.vendorId) === req.user.id) {
      throw ApiError.forbidden("You cannot book your own service.");
    }

    // Event date should be today or later.
    const eventDate = new Date(body.eventDate);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (Number.isNaN(eventDate.getTime()) || eventDate < today) {
      throw ApiError.badRequest("Choose an event date in the future.");
    }

    // Prevent duplicate active requests for the same service and event date.
    const dayStart = new Date(eventDate);
    dayStart.setUTCHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart);
    dayEnd.setUTCDate(dayEnd.getUTCDate() + 1);

    const duplicate = await Booking.findOne({
      customerId: req.user.id,
      serviceId: service._id,
      eventDate: { $gte: dayStart, $lt: dayEnd },
      status: { $in: ["pending", "accepted"] },
    });

    if (duplicate) {
      throw ApiError.conflict("You already have an active request for this service on that date.");
    }

    const booking = await Booking.create({
      serviceId: service._id,
      vendorId: service.vendorId,
      customerId: req.user.id,
      eventDate: dayStart,
      eventLocation: body.eventLocation,
      message: body.message,
      status: "pending",
    });

    const [data] = await enrichBookings([booking]);
    res.status(201).json({ success: true, message: "Booking request sent to the vendor.", data });
  }),
);

/** GET /api/bookings/mine — the signed-in customer's requests. */
router.get(
  "/mine",
  requireAuth,
  requireRole("customer"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    const bookings = await Booking.find({ customerId: req.user.id }).sort({ createdAt: -1 });
    res.json({ success: true, data: await enrichBookings(bookings) });
  }),
);

/** GET /api/bookings/vendor — requests received by the signed-in vendor. */
router.get(
  "/vendor",
  requireAuth,
  requireRole("vendor"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    const bookings = await Booking.find({ vendorId: req.user.id }).sort({ createdAt: -1 });
    res.json({ success: true, data: await enrichBookings(bookings) });
  }),
);

/** GET /api/bookings/:id — only the customer, vendor or an admin involved. */
router.get(
  "/:id",
  requireAuth,
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw ApiError.notFound("Booking not found.");

    const booking = await Booking.findById(req.params.id);
    if (!booking) throw ApiError.notFound("Booking not found.");

    const allowed =
      req.user.role === "admin" ||
      String(booking.customerId) === req.user.id ||
      String(booking.vendorId) === req.user.id;

    if (!allowed) throw ApiError.forbidden("You cannot view this booking.");

    const [data] = await enrichBookings([booking]);
    res.json({ success: true, data });
  }),
);

/** PATCH /api/bookings/:id/cancel — customer cancels a pending request. */
router.patch(
  "/:id/cancel",
  requireAuth,
  requireRole("customer"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw ApiError.notFound("Booking not found.");

    const booking = await Booking.findById(req.params.id);
    if (!booking) throw ApiError.notFound("Booking not found.");
    if (String(booking.customerId) !== req.user.id) {
      throw ApiError.forbidden("You can only cancel your own booking requests.");
    }
    if (booking.status !== "pending") {
      throw ApiError.badRequest("Only pending booking requests can be cancelled.");
    }

    booking.status = "cancelled";
    await booking.save();

    const [data] = await enrichBookings([booking]);
    res.json({ success: true, message: "Booking request cancelled.", data });
  }),
);

/** PATCH /api/bookings/:id/status — vendor accepts or rejects a pending request. */
router.patch(
  "/:id/status",
  requireAuth,
  requireRole("vendor"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw ApiError.notFound("Booking not found.");

    const body = bookingStatusSchema.parse(req.body);
    const booking = await Booking.findById(req.params.id);
    if (!booking) throw ApiError.notFound("Booking not found.");

    if (String(booking.vendorId) !== req.user.id) {
      throw ApiError.forbidden("You can only manage requests for your own services.");
    }
    if (booking.status !== "pending") {
      throw ApiError.badRequest("Only pending booking requests can be accepted or rejected.");
    }

    booking.status = body.status;
    await booking.save();

    const [data] = await enrichBookings([booking]);
    res.json({ success: true, message: `Booking ${body.status}.`, data });
  }),
);

export default router;
