import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { jwt } from "better-auth/plugins";
import { createAuthMiddleware, APIError } from "better-auth/api";
import { getDb } from "./config/db.js";

/**
 * Better Auth configuration.
 *
 * Better Auth owns the auth collections: user, session, account and verification.
 * The business collections (services, bookings, transactions) live in Mongoose.
 */

const API_URL: string = process.env.API_URL || `http://localhost:${process.env.PORT || 5000}`;
const CLIENT_URL: string = process.env.CLIENT_URL || "http://localhost:3000";

// The frontend proxies /api/auth/* to this API. Better Auth must therefore
// build callback URLs on the frontend origin so the browser only ever sees
// first-party auth cookies. JWT issuer/audience stay on the API URL.
const AUTH_URL: string = CLIENT_URL;

interface SocialProviderConfig {
  clientId: string;
  clientSecret: string;
}

const socialProviders: Record<string, SocialProviderConfig> = {};

// Google login is optional. It only turns on when both keys are configured.
if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
  socialProviders.google = {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  };
}

const db = getDb();

interface HookUser {
  id?: string;
  email?: string;
  name?: string;
  role?: unknown;
  isBlocked?: unknown;
  subscriptionPlan?: unknown;
  [key: string]: unknown;
}

export const auth = betterAuth({
  appName: "WedPlan",
  baseURL: AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  trustedOrigins: [CLIENT_URL],

  // Send OAuth errors (expired state, cancelled consent, invalid code) back to
  // the frontend sign-in page instead of the API's JSON 404 page.
  onAPIError: {
    errorURL: `${CLIENT_URL}/sign-in`,
  },

  database: mongodbAdapter(db),

  // OAuth state is stored in MongoDB (see verification collection). Skip the
  // extra signed state cookie check because the frontend and API run on
  // different domains in production and privacy settings can block that cookie,
  // which would surface as "state_mismatch".
  account: {
    storeStateStrategy: "database",
    skipStateCookieCheck: true,
  },

  emailAndPassword: {
    enabled: true,
    minPasswordLength: 6,
    maxPasswordLength: 128,
  },

  socialProviders,

  // Extra profile fields stored on the Better Auth user document.
  user: {
    additionalFields: {
      role: {
        type: "string",
        required: false,
        defaultValue: "customer",
        input: true, // role is chosen at sign-up
      },
      isBlocked: {
        type: "boolean",
        required: false,
        defaultValue: false,
        input: false, // only admins may change this
      },
      businessName: {
        type: "string",
        required: false,
        input: true,
      },
      subscriptionPlan: {
        type: "string",
        required: false,
        defaultValue: "free",
        input: false, // only Stripe webhooks may upgrade a vendor
      },
      subscriptionExpiresAt: {
        type: "date",
        required: false,
        input: false,
      },
    },
  },

  // Never let a public sign-up create an admin, even if the request is forged.
  databaseHooks: {
    user: {
      create: {
        before: async (user: HookUser) => {
          const safeRole = ["vendor", "customer"].includes(user.role as string) ? user.role : "customer";
          return {
            data: {
              ...user,
              role: safeRole,
              isBlocked: false,
              subscriptionPlan: "free",
            },
          };
        },
      },
    },
  },

  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      // Enforce the password rules on the server as well as the client.
      if (ctx.path === "/sign-up/email") {
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        const { password, role } = body;

        if (role === "admin") {
          throw new APIError("BAD_REQUEST", {
            message: "Admin accounts cannot be created through public registration.",
          });
        }

        const valid =
          typeof password === "string" &&
          password.length >= 6 &&
          /[A-Z]/.test(password) &&
          /[a-z]/.test(password);

        if (!valid) {
          throw new APIError("BAD_REQUEST", {
            message: "Password must be at least 6 characters and include uppercase and lowercase letters.",
          });
        }
      }
    }),
  },

  // TODO (Backend API): Configure BETTER_AUTH_SECRET, API_URL and CLIENT_URL. The client verifies JWTs against /api/auth/jwks.
  plugins: [
    jwt({
      jwt: {
        issuer: API_URL,
        audience: API_URL,
        expirationTime: "7d",
        definePayload: ({ user }: { user: HookUser }) => ({
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
        }),
      },
    }),
  ],

  advanced: {
    // In production the client and API live on different domains, so the
    // session cookie must be sent cross-site.
    defaultCookieAttributes: {
      sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
      secure: process.env.NODE_ENV === "production",
    },
  },
});
