import express, { type Request, type Response } from "express";
import { randomUUID } from "node:crypto";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import rateLimit from "express-rate-limit";
import mongoose, { type Model, type QueryFilter } from "mongoose";
import { z } from "zod";
import multer from "multer";
import { ObjectId, type Document, type Filter } from "mongodb";
import type Stripe from "stripe";
import { toNodeHandler } from "better-auth/node";
import { asyncHandler } from "./utils/asyncHandler.js";
import { ApiError } from "./utils/ApiError.js";
import { requireAuth, requireRole } from "./middleware/auth.js";
import { notFoundHandler, errorHandler } from "./middleware/error.js";
import { connectDB, getDb } from "./config/db.js";
import {
  stripe,
  PREMIUM_PRICE_CENTS,
  PREMIUM_PRICE_USD,
  PREMIUM_DURATION_DAYS,
} from "./config/stripe.js";
import { Service, SERVICE_CATEGORIES } from "./models/Service.js";
import { Booking } from "./models/Booking.js";
import { Transaction, type TransactionDocument } from "./models/Transaction.js";
import {
  findUserById,
  getUsersByIds,
  isPremium,
  publicUser,
  userIdFilter,
} from "./utils/users.js";
import {
  serializeBooking,
  serializeService,
  serializeTransaction,
} from "./utils/serialize.js";
import {
  bookingBodySchema,
  bookingStatusSchema,
  profileSchema,
  serviceBodySchema,
  serviceStatusSchema,
  serviceUpdateSchema,
} from "./utils/validators.js";
import type {
  AuthUser,
  AuthenticatedRequest,
  Role,
  ServiceStatus,
  UserDocument,
} from "./types.js";

const app = express();

// Vercel imports this file directly as the Express entry point, but Better
// Auth reads the database as soon as it is loaded. Connect first, then import
// Better Auth dynamically. `connectDB()` caches its connection, so the local
// server (`src/server.ts`) reuses the connection it already opened.
await connectDB();
const { auth } = await import("./auth.js");

// ── Shared helper types ──────────────────────────────────────────────────────

type ServiceDocument = Awaited<ReturnType<typeof Service.find>>[number];
type ServiceRaw = typeof Service extends Model<infer Raw> ? Raw : never;
type ServiceFilter = QueryFilter<ServiceRaw>;
type ServiceCategory = (typeof SERVICE_CATEGORIES)[number];
type BookingDocument = Awaited<ReturnType<typeof Booking.find>>[number];

const ROLES: readonly Role[] = ["admin", "vendor", "customer"];
const SERVICE_STATUSES: readonly ServiceStatus[] = ["pending", "approved", "rejected"];

// ── Shared route helpers ─────────────────────────────────────────────────────

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const queryString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const isServiceCategory = (value: unknown): value is ServiceCategory =>
  typeof value === "string" && SERVICE_CATEGORIES.includes(value as ServiceCategory);

const isRole = (value: string): value is Role => (ROLES as readonly string[]).includes(value);

const isServiceStatus = (value: string): value is ServiceStatus =>
  (SERVICE_STATUSES as readonly string[]).includes(value);

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const isObjectId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f\d]{24}$/i.test(value);

const blockSchema = z.object({ isBlocked: z.boolean() });
const demoSessionSchema = z.object({ sessionId: z.string().min(1) });

/** Add vendor details to a list of service documents. */
async function attachVendors(services: ServiceDocument[]) {
  const db = getDb();
  const vendorMap = await getUsersByIds(
    db,
    services.map((service) => service.vendorId),
  );

  return services.map((service) =>
    serializeService(service, vendorMap.get(String(service.vendorId)) ?? null),
  );
}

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
      vendor: service ? (users.get(String(service.vendorId)) ?? null) : null,
      customer: users.get(String(booking.customerId)) ?? null,
    });
  });
}

/** Shape returned by the checkout status endpoint. */
function transactionPayload(transaction: TransactionDocument, sessionId: string) {
  return {
    id: String(transaction._id),
    sessionId,
    status: transaction.status,
    plan: transaction.plan,
    amount: transaction.amount,
    currency: transaction.currency,
    createdAt: transaction.createdAt,
  };
}

/**
 * Mark a Stripe Checkout session as paid and grant Premium.
 *
 * Both the verified webhook and the success-page status check call this. The
 * caller must pass a session that Stripe reports as paid, so the success
 * redirect alone can never unlock Premium.
 */
async function activatePremiumForSession(
  session: Stripe.Checkout.Session,
): Promise<TransactionDocument | null> {
  if (session.payment_status !== "paid") return null;

  const db = getDb();
  const metadataTransactionId = session.metadata?.transactionId;

  // Frontend-created sessions store the transaction id in metadata; sessions
  // created by the backend link it through stripeSessionId.
  const existing =
    (await Transaction.findOne({ stripeSessionId: session.id })) ??
    (isObjectId(metadataTransactionId)
      ? await Transaction.findById(metadataTransactionId)
      : null);

  const rawVendorId =
    existing?.vendorId || session.metadata?.vendorId || session.client_reference_id;
  if (!rawVendorId) return null;

  const vendorId = String(rawVendorId);

  // Idempotency: a repeated poll or webhook must not extend Premium twice.
  if (existing?.status === "success") return existing;

  const subscriptionId =
    typeof session.subscription === "string"
      ? session.subscription
      : session.subscription?.id ?? null;

  const transaction =
    existing ??
    new Transaction({
      vendorId,
      plan: "premium",
      amount: PREMIUM_PRICE_USD,
      currency: "usd",
      status: "pending",
    });

  transaction.status = "success";
  transaction.stripeSessionId = session.id;
  transaction.stripeSubscriptionId = subscriptionId;
  await transaction.save();

  const expiresAt = new Date(Date.now() + PREMIUM_DURATION_DAYS * 24 * 60 * 60 * 1000);
  await db.collection("user").updateOne(userIdFilter(vendorId), {
    $set: {
      subscriptionPlan: "premium",
      subscriptionExpiresAt: expiresAt,
      updatedAt: new Date(),
    },
  });

  console.log(`Premium activated for vendor ${vendorId} (session ${session.id})`);
  return transaction;
}

// Vercel rejects request bodies over 4.5 MB before the function even runs, so
// keep uploads comfortably below that.
const UPLOAD_MAX_BYTES = 4 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: UPLOAD_MAX_BYTES },
  fileFilter: (_req, file, callback) => {
    if (!file.mimetype.startsWith("image/")) {
      return callback(new ApiError(400, "Only image files are allowed."));
    }
    callback(null, true);
  },
});

/** Shape of the subset of the ImgBB response used by the upload route. */
interface ImgBbResponse {
  success?: boolean;
  data?: {
    display_url?: string;
    url?: string;
    delete_url?: string;
  };
  error?: {
    message?: string;
    code?: number;
  };
}

/**
 * Store an uploaded image in MongoDB and return a URL that serves it back.
 * This is the fallback used when ImgBB is not configured or rejects the upload,
 * so creating an account never fails just because the photo could not be hosted.
 */
async function storeImageInDatabase(file: {
  mimetype: string;
  size: number;
  buffer: Buffer;
}): Promise<string> {
  const db = getDb();
  const result = await db.collection("uploads").insertOne({
    contentType: file.mimetype,
    size: file.size,
    // Base64 keeps the stored value a plain string, which the driver returns
    // untouched on read.
    data: file.buffer.toString("base64"),
    createdAt: new Date(),
  });

  const baseUrl = process.env.API_URL || `http://localhost:${process.env.PORT || 5000}`;
  return `${baseUrl}/api/uploads/${String(result.insertedId)}`;
}

// ── Stripe webhook handler ───────────────────────────────────────────────────

/**
 * POST /api/webhooks/stripe
 * Optional Stripe webhook. When a signing secret is configured, verified events
 * grant Premium immediately. The success-page status check can also confirm a
 * paid session through the Stripe API, so this webhook is not required.
 * The route is mounted with express.raw() so the signature can be checked
 * before any JSON parsing happens.
 */
async function handleStripeWebhook(req: Request, res: Response): Promise<void> {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!stripe || !webhookSecret) {
    res.status(503).json({ success: false, message: "Stripe webhook is not configured." });
    return;
  }

  // TODO (Payment integration): NEVER activate premium from the success redirect. Only a signature-verified webhook or a session that Stripe reports as paid may mark the transaction successful.
  const signature = req.headers["stripe-signature"];
  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(
      req.body as Buffer,
      typeof signature === "string" ? signature : "",
      webhookSecret,
    );
  } catch (error) {
    console.error("Invalid Stripe webhook signature:", errorMessage(error));
    res.status(400).json({ success: false, message: "Invalid webhook signature." });
    return;
  }

  try {
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        await activatePremiumForSession(event.data.object as Stripe.Checkout.Session);
        break;

      case "checkout.session.expired":
      case "checkout.session.async_payment_failed": {
        const session = event.data.object as Stripe.Checkout.Session;
        const transactionId = session.metadata?.transactionId;
        // Frontend-created sessions link their pending row through metadata;
        // backend-created sessions link it through stripeSessionId.
        if (isObjectId(transactionId)) {
          await Transaction.updateOne(
            { _id: transactionId, status: "pending" },
            { $set: { status: "failed", stripeSessionId: session.id } },
          );
        } else {
          await Transaction.updateOne(
            { stripeSessionId: session.id, status: "pending" },
            { $set: { status: "failed" } },
          );
        }
        break;
      }

      default:
        break;
    }
  } catch (error) {
    // Returning 500 makes Stripe retry the webhook.
    console.error("Stripe webhook handling failed:", error);
    res.status(500).json({ success: false, message: "Webhook handling failed." });
    return;
  }

  res.json({ received: true });
}

// ── App middleware ───────────────────────────────────────────────────────────

app.set("trust proxy", 1);
app.use(helmet({ crossOriginResourcePolicy: false }));

const allowedOrigins: string[] = (process.env.CLIENT_URL || "http://localhost:3000")
  .split(",")
  .map((origin) => origin.trim());

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  }),
);

// TODO (Payment integration): The Stripe webhook must keep express.raw() and verified signatures before any JSON middleware.

// Stripe needs the RAW body to verify the webhook signature, so this route
// must be registered before express.json().
app.post("/api/webhooks/stripe", express.raw({ type: "application/json" }), asyncHandler(handleStripeWebhook));

// Better Auth must also run before the JSON body parser.
app.all("/api/auth/*splat", toNodeHandler(auth));

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(morgan("dev"));

// Basic protection against abuse. Auth endpoints have their own rate limits.
app.use(
  "/api",
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 600,
    standardHeaders: "draft-7",
    legacyHeaders: false,
  }),
);

// ── Health ───────────────────────────────────────────────────────────────────

/** GET /api/health — simple uptime check used by hosting providers. */
app.get("/api/health", (_req: Request, res: Response) => {
  res.json({
    success: true,
    message: "WedPlan API is running",
    timestamp: new Date().toISOString(),
  });
});

// ── Services ─────────────────────────────────────────────────────────────────

/**
 * GET /api/services
 * Public list of approved + active services with search, filter and sort.
 */
app.get(
  "/api/services",
  asyncHandler(async (req, res) => {
    const search = queryString(req.query.search);
    const category = queryString(req.query.category);
    const location = queryString(req.query.location);
    const sort = queryString(req.query.sort) ?? "newest";
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 12));

    const filter: ServiceFilter = { status: "approved", isActive: true };

    if (search?.trim()) {
      filter.serviceName = { $regex: escapeRegex(search.trim()), $options: "i" };
    }
    if (isServiceCategory(category)) {
      filter.category = category;
    }
    if (location?.trim()) {
      filter.location = { $regex: escapeRegex(location.trim()), $options: "i" };
    }

    const sortOptions: Record<string, 1 | -1> =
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
app.get(
  "/api/services/mine",
  requireAuth,
  requireRole("vendor"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    const services = await Service.find({ vendorId: req.user.id }).sort({ createdAt: -1 });
    res.json({ success: true, data: await attachVendors(services) });
  }),
);

/**
 * GET /api/services/:id
 * Private details route. Owners and admins can also see unapproved services.
 */
app.get(
  "/api/services/:id",
  requireAuth,
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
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
app.post(
  "/api/services",
  requireAuth,
  requireRole("vendor"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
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
app.patch(
  "/api/services/:id",
  requireAuth,
  requireRole("vendor"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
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
app.delete(
  "/api/services/:id",
  requireAuth,
  requireRole("vendor"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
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

// ── Bookings ─────────────────────────────────────────────────────────────────

/** POST /api/bookings — customers request a booking for an approved service. */
app.post(
  "/api/bookings",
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
app.get(
  "/api/bookings/mine",
  requireAuth,
  requireRole("customer"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    const bookings = await Booking.find({ customerId: req.user.id }).sort({ createdAt: -1 });
    res.json({ success: true, data: await enrichBookings(bookings) });
  }),
);

/** GET /api/bookings/vendor — requests received by the signed-in vendor. */
app.get(
  "/api/bookings/vendor",
  requireAuth,
  requireRole("vendor"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    const bookings = await Booking.find({ vendorId: req.user.id }).sort({ createdAt: -1 });
    res.json({ success: true, data: await enrichBookings(bookings) });
  }),
);

/** GET /api/bookings/:id — only the customer, vendor or an admin involved. */
app.get(
  "/api/bookings/:id",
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
app.patch(
  "/api/bookings/:id/cancel",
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
app.patch(
  "/api/bookings/:id/status",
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

// ── Users ────────────────────────────────────────────────────────────────────

/** GET /api/users/me — fresh profile for the signed-in user. */
app.get(
  "/api/users/me",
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
app.patch(
  "/api/users/me",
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

// ── Uploads ──────────────────────────────────────────────────────────────────

/**
 * POST /api/uploads
 * Accepts an image file and uploads it to ImgBB, returning a hosted URL.
 * Public because the sign-up form needs it before the user has an account.
 * If ImgBB is unavailable or its key is rejected, the image is stored in the
 * database instead so the caller still gets a working URL.
 */
app.post(
  "/api/uploads",
  upload.single("image"),
  asyncHandler(async (req, res) => {
    if (!req.file) throw ApiError.badRequest("Choose an image file to upload.");

    const apiKey = process.env.IMGBB_API_KEY;

    if (apiKey) {
      try {
        const form = new FormData();
        form.append("image", req.file.buffer.toString("base64"));
        form.append("name", `wedplan-${Date.now()}`);

        const response = await fetch(`https://api.imgbb.com/1/upload?key=${apiKey}`, {
          method: "POST",
          body: form,
          // Do not let a slow image host exceed the serverless timeout: if this
          // takes too long we fall back to storing the image ourselves.
          signal: AbortSignal.timeout(6000),
        });

        const result = (await response.json().catch(() => null)) as ImgBbResponse | null;
        const url = result?.data?.display_url || result?.data?.url;

        if (response.ok && result?.success && url) {
          res.status(201).json({
            success: true,
            data: { url, deleteUrl: result.data?.delete_url },
          });
          return;
        }

        // ImgBB refused (for example an expired key or rate limit). Log it and
        // fall through to our own storage instead of failing the request.
        console.warn("ImgBB upload rejected:", result?.error?.code, result?.error?.message);
      } catch (error) {
        console.warn("ImgBB upload failed:", error instanceof Error ? error.message : error);
      }
    }

    const url = await storeImageInDatabase(req.file);
    res.status(201).json({ success: true, data: { url } });
  }),
);

/**
 * GET /api/uploads/:id
 * Serves an image stored in MongoDB by the upload route above.
 */
app.get(
  "/api/uploads/:id",
  asyncHandler(async (req, res) => {
    const id = String(req.params.id ?? "");
    if (!/^[a-f0-9]{24}$/i.test(id)) {
      throw ApiError.notFound("That image could not be found.");
    }

    const db = getDb();
    const stored = await db.collection("uploads").findOne({ _id: new ObjectId(id) });
    if (!stored) throw ApiError.notFound("That image could not be found.");

    res.set("Content-Type", String(stored.contentType || "application/octet-stream"));
    res.set("Cache-Control", "public, max-age=31536000, immutable");
    res.send(Buffer.from(String(stored.data), "base64"));
  }),
);

// ── Subscriptions and Stripe checkout ────────────────────────────────────────

/**
 * POST /api/subscriptions/pending
 * The Next.js /api/checkout_session route calls this before creating a Stripe
 * session. Recording the attempt keeps the admin transaction history and the
 * success page in sync. No payment is confirmed here.
 */
app.post(
  "/api/subscriptions/pending",
  requireAuth,
  requireRole("vendor"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    if (isPremium(req.user)) {
      throw ApiError.badRequest("You already have an active Premium subscription.");
    }

    const transaction = await Transaction.create({
      vendorId: req.user.id,
      plan: "premium",
      amount: PREMIUM_PRICE_USD,
      currency: "usd",
      status: "pending",
    });

    res.status(201).json({
      success: true,
      data: { transactionId: String(transaction._id) },
    });
  }),
);

// ── Demo payments (no real money) ────────────────────────────────────────────

/**
 * Real Stripe Checkout is the default. Set PAYMENT_MODE=demo to use the
 * built-in simulated checkout instead (no Stripe keys or cards needed).
 */
const isDemoPaymentMode = (): boolean =>
  (process.env.PAYMENT_MODE ?? "stripe").toLowerCase() === "demo";

/**
 * POST /api/subscriptions/demo/start
 * Creates a pending Premium purchase for the built-in demo checkout.
 * No payment provider is contacted and no card is charged.
 */
app.post(
  "/api/subscriptions/demo/start",
  requireAuth,
  requireRole("vendor"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    if (!isDemoPaymentMode()) {
      throw ApiError.notFound("Demo checkout is turned off.");
    }

    if (isPremium(req.user)) {
      throw ApiError.badRequest("You already have an active Premium subscription.");
    }

    // Demo mode reuses stripeSessionId as a generic provider session id so the
    // existing success-page polling endpoint keeps working unchanged.
    const sessionId = `demo_${randomUUID().replace(/-/g, "")}`;

    const transaction = await Transaction.create({
      vendorId: req.user.id,
      plan: "premium",
      amount: PREMIUM_PRICE_USD,
      currency: "usd",
      stripeSessionId: sessionId,
      status: "pending",
    });

    res.status(201).json({
      success: true,
      data: {
        sessionId,
        transactionId: String(transaction._id),
        amount: PREMIUM_PRICE_USD,
        currency: "usd",
      },
    });
  }),
);

/**
 * POST /api/subscriptions/demo/complete
 * Simulates the payment provider's server-to-server confirmation. Only the
 * signed-in vendor who owns the pending demo session can complete it.
 */
app.post(
  "/api/subscriptions/demo/complete",
  requireAuth,
  requireRole("vendor"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    if (!isDemoPaymentMode()) {
      throw ApiError.notFound("Demo checkout is turned off.");
    }

    const { sessionId } = demoSessionSchema.parse(req.body);

    const transaction = await Transaction.findOne({
      stripeSessionId: sessionId,
      vendorId: req.user.id,
    });

    if (!transaction) {
      throw ApiError.notFound("Demo checkout session not found.");
    }

    // Idempotency: a repeated click must not create a second Premium period.
    if (transaction.status === "success") {
      res.json({ success: true, data: transactionPayload(transaction, sessionId) });
      return;
    }

    if (transaction.status !== "pending") {
      throw ApiError.badRequest("This demo checkout is no longer pending.");
    }

    transaction.status = "success";
    await transaction.save();

    const expiresAt = new Date(Date.now() + PREMIUM_DURATION_DAYS * 24 * 60 * 60 * 1000);
    await getDb().collection("user").updateOne(userIdFilter(req.user.id), {
      $set: {
        subscriptionPlan: "premium",
        subscriptionExpiresAt: expiresAt,
        updatedAt: new Date(),
      },
    });

    console.log(`Demo payment approved for vendor ${req.user.id} (session ${sessionId})`);

    res.json({ success: true, data: transactionPayload(transaction, sessionId) });
  }),
);

/**
 * POST /api/subscriptions/demo/cancel
 * Marks an unfinished demo checkout as failed when the vendor cancels.
 */
app.post(
  "/api/subscriptions/demo/cancel",
  requireAuth,
  requireRole("vendor"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    if (!isDemoPaymentMode()) {
      throw ApiError.notFound("Demo checkout is turned off.");
    }

    const { sessionId } = demoSessionSchema.parse(req.body);

    const transaction = await Transaction.findOne({
      stripeSessionId: sessionId,
      vendorId: req.user.id,
    });

    if (!transaction) {
      throw ApiError.notFound("Demo checkout session not found.");
    }

    if (transaction.status === "pending") {
      transaction.status = "failed";
      await transaction.save();
    }

    res.json({ success: true, data: transactionPayload(transaction, sessionId) });
  }),
);

/**
 * POST /api/subscriptions/checkout
 * Creates a Stripe Checkout session for the signed-in vendor only.
 * Premium is NOT activated here — only the webhook can do that.
 */
app.post(
  "/api/subscriptions/checkout",
  requireAuth,
  requireRole("vendor"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    if (!stripe) {
      throw new ApiError(
        503,
        "Stripe is not configured. Add STRIPE_SECRET_KEY to the backend environment.",
      );
    }
    if (isPremium(req.user)) {
      throw ApiError.badRequest("You already have an active Premium subscription.");
    }

    const clientUrl = process.env.CLIENT_URL || "http://localhost:3000";

    // Create a pending record before redirecting to Stripe.
    const transaction = await Transaction.create({
      vendorId: req.user.id,
      plan: "premium",
      amount: PREMIUM_PRICE_USD,
      currency: "usd",
      status: "pending",
    });

    // TODO (Payment integration): Replace this Stripe Checkout call with your payment provider if you are not using Stripe.
    const session = await stripe.checkout.sessions.create({
      // The pinned Stripe API types no longer expose this legacy field, but the
      // Checkout endpoint still accepts it and the behaviour must stay the same.
      payment_method_types: ["card"],
      mode: "payment",
      client_reference_id: req.user.id,
      customer_email: req.user.email,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "usd",
            unit_amount: PREMIUM_PRICE_CENTS,
            product_data: {
              name: "WedPlan Premium",
              description: `Unlimited services, premium badge and priority placement for ${PREMIUM_DURATION_DAYS} days.`,
            },
          },
        },
      ],
      metadata: {
        vendorId: req.user.id,
        transactionId: String(transaction._id),
        plan: "premium",
      },
      success_url: `${clientUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${clientUrl}/payment/cancel?session_id={CHECKOUT_SESSION_ID}`,
    } as unknown as Stripe.Checkout.SessionCreateParams);

    transaction.stripeSessionId = session.id;
    await transaction.save();

    res.json({ success: true, data: { url: session.url, sessionId: session.id } });
  }),
);

/**
 * GET /api/subscriptions/checkout/:sessionId
 * The success page polls this. When a session is still pending, the server asks
 * Stripe whether the payment succeeded before granting Premium. No webhook is
 * required, and the redirect alone never unlocks the plan.
 */
app.get(
  "/api/subscriptions/checkout/:sessionId",
  requireAuth,
  requireRole("vendor"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    const sessionId = String(req.params.sessionId);

    // Backend-created checkouts already have their pending transaction linked
    // to the Stripe session id.
    const transaction = await Transaction.findOne({
      stripeSessionId: sessionId,
      vendorId: req.user.id,
    });

    if (transaction) {
      // Backend-created checkouts already link their pending transaction to the
      // Stripe session id. Confirm with Stripe before reporting success.
      if (transaction.status === "pending" && stripe) {
        try {
          const session = await stripe.checkout.sessions.retrieve(sessionId);

          if (session.payment_status === "paid") {
            const confirmed = await activatePremiumForSession(session);
            res.json({
              success: true,
              data: transactionPayload(confirmed ?? transaction, sessionId),
            });
            return;
          }

          if (session.status === "expired") {
            transaction.status = "failed";
            await transaction.save();
          }
        } catch {
          // Stripe is unreachable: keep the stored status and let the page retry.
        }
      }

      res.json({ success: true, data: transactionPayload(transaction, sessionId) });
      return;
    }

    // Frontend-created checkouts (/api/checkout_session) store the pending
    // transaction id in Stripe metadata instead. Ask Stripe who owns the
    // session before showing anything, then confirm the paid status with Stripe.
    if (!stripe) throw ApiError.notFound("Transaction not found.");

    let session: Stripe.Checkout.Session;
    try {
      session = await stripe.checkout.sessions.retrieve(sessionId);
    } catch {
      throw ApiError.notFound("Transaction not found.");
    }

    const ownerId = String(session.metadata?.vendorId || session.client_reference_id || "");
    if (!ownerId || ownerId !== req.user.id) {
      throw ApiError.notFound("Transaction not found.");
    }

    const linkedId = session.metadata?.transactionId;
    const linked = isObjectId(linkedId)
      ? await Transaction.findOne({ _id: linkedId, vendorId: req.user.id })
      : null;

    if (linked) {
      if (linked.status === "pending") {
        if (session.payment_status === "paid") {
          // Stripe confirms the card was charged. This is the server-side
          // confirmation that replaces the webhook in this project.
          const confirmed = await activatePremiumForSession(session);
          res.json({
            success: true,
            data: transactionPayload(confirmed ?? linked, sessionId),
          });
          return;
        }

        // Keep a stale pending row honest once Stripe has expired the session.
        if (session.status === "expired") {
          linked.status = "failed";
          await linked.save();
        }
      }

      res.json({ success: true, data: transactionPayload(linked, sessionId) });
      return;
    }

    // No transaction was linked yet (for example, an older checkout). If Stripe
    // says it is paid, record it and activate Premium now.
    if (session.payment_status === "paid") {
      const confirmed = await activatePremiumForSession(session);
      if (confirmed) {
        res.json({ success: true, data: transactionPayload(confirmed, sessionId) });
        return;
      }
    }

    // The payment has not been confirmed yet. Report pending so the success
    // page keeps polling instead of claiming Premium from a redirect.
    res.json({
      success: true,
      data: {
        id: session.id,
        sessionId: session.id,
        status: session.status === "expired" ? "failed" : "pending",
        plan: "premium",
        amount: PREMIUM_PRICE_USD,
        currency: session.currency || "usd",
        createdAt: new Date(session.created * 1000).toISOString(),
      },
    });
  }),
);

// ── Admin ────────────────────────────────────────────────────────────────────

// Every route below is admin-only, on the server (not just the UI).
app.use("/api/admin", requireAuth, requireRole("admin"));

/** GET /api/admin/stats — numbers for the overview cards. */
app.get(
  "/api/admin/stats",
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

/** GET /api/admin/users?search=&role=&page=&limit= — paginated user list. */
app.get(
  "/api/admin/users",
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
app.get(
  "/api/admin/users/:id",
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

/** PATCH /api/admin/users/:id/block — block or unblock a customer/vendor. */
app.patch(
  "/api/admin/users/:id/block",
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

/** GET /api/admin/services?search=&status=&category=&page=&limit= — all services. */
app.get(
  "/api/admin/services",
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
app.patch(
  "/api/admin/services/:id/status",
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw ApiError.notFound("Service not found.");

    const body = serviceStatusSchema.parse(req.body);
    const service = await Service.findById(req.params.id);
    if (!service) throw ApiError.notFound("Service not found.");

    service.status = body.status;
    service.rejectionReason =
      body.status === "rejected" ? body.rejectionReason || "Not approved." : "";
    await service.save();

    const vendors = await getUsersByIds(getDb(), [service.vendorId]);
    res.json({
      success: true,
      message: `Service ${body.status}.`,
      data: serializeService(service, vendors.get(String(service.vendorId)) ?? null),
    });
  }),
);

/** DELETE /api/admin/services/:id — remove any service from the platform. */
app.delete(
  "/api/admin/services/:id",
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw ApiError.notFound("Service not found.");

    const service = await Service.findById(req.params.id);
    if (!service) throw ApiError.notFound("Service not found.");

    await service.deleteOne();
    res.json({ success: true, message: "Service removed from the platform." });
  }),
);

/** GET /api/admin/transactions — payment history, read-only. */
app.get(
  "/api/admin/transactions",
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

// ── Fallbacks ────────────────────────────────────────────────────────────────

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
