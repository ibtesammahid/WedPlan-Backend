import Stripe from "stripe";

// TODO (Payment integration): Add STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET to backend/.env. Stripe stays null until the key exists.

/** Stripe is optional in local development. Routes return a clear error if unset. */
const secretKey: string | undefined = process.env.STRIPE_SECRET_KEY;
export const stripe: Stripe | null = secretKey ? new Stripe(secretKey) : null;

export const PREMIUM_PRICE_USD: number = 29;
export const PREMIUM_PRICE_CENTS: number = PREMIUM_PRICE_USD * 100;
export const PREMIUM_DURATION_DAYS: number = 30;
