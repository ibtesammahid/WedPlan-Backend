import express, { type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import rateLimit from "express-rate-limit";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./auth";
import { stripeWebhook } from "./routes/subscriptions.routes";
import servicesRoutes from "./routes/services.routes";
import bookingsRoutes from "./routes/bookings.routes";
import usersRoutes from "./routes/users.routes";
import adminRoutes from "./routes/admin.routes";
import uploadsRoutes from "./routes/uploads.routes";
import subscriptionsRoutes from "./routes/subscriptions.routes";
import { notFoundHandler, errorHandler } from "./middleware/error";

const app = express();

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
app.post("/api/webhooks/stripe", express.raw({ type: "application/json" }), stripeWebhook);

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

app.get("/api/health", (_req: Request, res: Response) => {
  res.json({
    success: true,
    message: "WedPlan API is running",
    timestamp: new Date().toISOString(),
  });
});

app.use("/api/services", servicesRoutes);
app.use("/api/bookings", bookingsRoutes);
app.use("/api/users", usersRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/uploads", uploadsRoutes);
app.use("/api/subscriptions", subscriptionsRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
