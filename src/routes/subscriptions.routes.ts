import express from "express";
import type Stripe from "stripe";
import { asyncHandler } from "../utils/asyncHandler";
import { ApiError } from "../utils/ApiError";
import { requireAuth, requireRole } from "../middleware/auth";
import { getDb } from "../config/db";
import { userIdFilter } from "../utils/users";
import { Transaction } from "../models/Transaction";
import {
  stripe,
  PREMIUM_PRICE_CENTS,
  PREMIUM_PRICE_USD,
  PREMIUM_DURATION_DAYS,
} from "../config/stripe";
import { isPremium } from "../utils/users";
import type { AuthenticatedRequest } from "../types";

const router = express.Router();

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * POST /api/subscriptions/checkout
 * Creates a Stripe Checkout session for the signed-in vendor only.
 * Premium is NOT activated here — only the webhook can do that.
 */
router.post(
  "/checkout",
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
 * The success page polls this. It only reports what the webhook has written.
 */
router.get(
  "/checkout/:sessionId",
  requireAuth,
  requireRole("vendor"),
  asyncHandler<AuthenticatedRequest>(async (req, res) => {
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
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!stripe || !webhookSecret) {
    res.status(503).json({ success: false, message: "Stripe webhook is not configured." });
    return;
  }

  // TODO (Payment integration): NEVER activate premium from the success redirect. Only this signature-verified webhook may mark the transaction successful.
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

  const db = getDb();

  async function activatePremium(session: Stripe.Checkout.Session) {
    if (session.payment_status !== "paid") return;

    const transaction =
      (await Transaction.findOne({ stripeSessionId: session.id })) ??
      (session.metadata?.transactionId
        ? await Transaction.findById(session.metadata.transactionId)
        : null);

    const rawVendorId =
      transaction?.vendorId || session.metadata?.vendorId || session.client_reference_id;
    if (!rawVendorId) return;
    const vendorId = String(rawVendorId);

    // Idempotency: if this transaction is already successful, do nothing.
    if (transaction && transaction.status === "success") return;

    const subscriptionId =
      typeof session.subscription === "string"
        ? session.subscription
        : session.subscription?.id ?? null;

    if (transaction) {
      transaction.status = "success";
      transaction.stripeSessionId = session.id;
      transaction.stripeSubscriptionId = subscriptionId;
      await transaction.save();
    } else {
      await Transaction.create({
        vendorId,
        plan: "premium",
        amount: PREMIUM_PRICE_USD,
        currency: "usd",
        stripeSessionId: session.id,
        stripeSubscriptionId: subscriptionId,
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
        await activatePremium(event.data.object as Stripe.Checkout.Session);
        break;

      case "checkout.session.expired":
      case "checkout.session.async_payment_failed":
        await Transaction.updateOne(
          {
            stripeSessionId: (event.data.object as Stripe.Checkout.Session).id,
            status: "pending",
          },
          { $set: { status: "failed" } },
        );
        break;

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
});

/** Used for a quick config check in development. */
export function stripeConfigured(): boolean {
  return Boolean(stripe && process.env.STRIPE_WEBHOOK_SECRET);
}

export default router;
