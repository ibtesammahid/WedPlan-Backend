import Stripe from "stripe";

/** Stripe is optional in local development. Routes return a clear error if unset. */
export const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

export const PREMIUM_PRICE_USD = 29;
export const PREMIUM_PRICE_CENTS = PREMIUM_PRICE_USD * 100;
export const PREMIUM_DURATION_DAYS = 30;
