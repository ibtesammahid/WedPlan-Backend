import express from "express";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/ApiError.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { getDb } from "../config/db.js";
import { userIdFilter } from "../utils/users.js";
import { Transaction } from "../models/Transaction.js";
import {
  stripe,
  PREMIUM_PRICE_CENTS,
  PREMIUM_PRICE_USD,
  PREMIUM_DURATION_DAYS,
} from "../config/stripe.js";
import { isPremium } from "../utils/users.js";

const router = express.Router();

/**
 * POST /api/subscriptions/checkout
 * Creates a Stripe Checkout session for the signed-in vendor only.
 * Premium is NOT activated here — only the webhook can do that.
 */
router.post(
  "/checkout",
  requireAuth,
  requireRole("vendor"),
  asyncHandler(async (req, res) => {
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

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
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
    });

    transaction.stripeSessionId = session.id;
    await transaction.save();

    res.json({ success: true, data: { url: session.url, sessionId: session.id } });
  }),
);

/**
 * GET /api/subscriptions/checkout/:sessionId
 * The success page polls this. It only reports what the webhook has written.
 */
router.get(
  "/checkout/:sessionId",
  requireAuth,
  requireRole("vendor"),
  asyncHandler(async (req, res) => {
    const transaction = await Transaction.findOne({
      stripeSessionId: req.params.sessionId,
      vendorId: req.user.id,
    });

    if (!transaction) throw ApiError.notFound("Transaction not found.");

    res.json({
      success: true,
      data: {
        status: transaction.status,
        plan: transaction.plan,
        amount: transaction.amount,
        currency: transaction.currency,
        createdAt: transaction.createdAt,
      },
    });
  }),
);

/**
 * POST /api/webhooks/stripe
 * Stripe sends verified events here. This is the ONLY place premium access is granted.
 * Mounted with express.raw() in app.js so the signature can be checked.
 */
export const stripeWebhook = asyncHandler(async (req, res) => {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) {
    return res.status(503).json({ success: false, message: "Stripe webhook is not configured." });
  }

  const signature = req.headers["stripe-signature"];
  let event;

  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET,
    );
  } catch (error) {
    console.error("Invalid Stripe webhook signature:", error.message);
    return res.status(400).json({ success: false, message: "Invalid webhook signature." });
  }

  const db = getDb();

  async function activatePremium(session) {
    if (session.payment_status !== "paid") return;

    const transaction =
      (await Transaction.findOne({ stripeSessionId: session.id })) ??
      (session.metadata?.transactionId
        ? await Transaction.findById(session.metadata.transactionId)
        : null);

    const vendorId = transaction?.vendorId || session.metadata?.vendorId || session.client_reference_id;
    if (!vendorId) return;

    // Idempotency: if this transaction is already successful, do nothing.
    if (transaction && transaction.status === "success") return;

    if (transaction) {
      transaction.status = "success";
      transaction.stripeSessionId = session.id;
      transaction.stripeSubscriptionId = session.subscription || null;
      await transaction.save();
    } else {
      await Transaction.create({
        vendorId,
        plan: "premium",
        amount: PREMIUM_PRICE_USD,
        currency: "usd",
        stripeSessionId: session.id,
        stripeSubscriptionId: session.subscription || null,
        status: "success",
      });
    }

    const expiresAt = new Date(Date.now() + PREMIUM_DURATION_DAYS * 24 * 60 * 60 * 1000);
    await db.collection("user").updateOne(userIdFilter(String(vendorId)), {
      $set: {
        subscriptionPlan: "premium",
        subscriptionExpiresAt: expiresAt,
        updatedAt: new Date(),
      },
    });

    console.log(`Premium activated for vendor ${vendorId} (session ${session.id})`);
  }

  try {
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        await activatePremium(event.data.object);
        break;

      case "checkout.session.expired":
      case "checkout.session.async_payment_failed":
        await Transaction.updateOne(
          { stripeSessionId: event.data.object.id, status: "pending" },
          { $set: { status: "failed" } },
        );
        break;

      default:
        break;
    }
  } catch (error) {
    // Returning 500 makes Stripe retry the webhook.
    console.error("Stripe webhook handling failed:", error);
    return res.status(500).json({ success: false, message: "Webhook handling failed." });
  }

  res.json({ received: true });
});

/** Used for a quick config check in development. */
export function stripeConfigured() {
  return Boolean(stripe && process.env.STRIPE_WEBHOOK_SECRET);
}

export default router;
