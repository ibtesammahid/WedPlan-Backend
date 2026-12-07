# WedPlan Backend

TypeScript API for WedPlan, a role-based wedding services marketplace.

## Stack

- Express 5 + TypeScript (run with `tsx`)
- MongoDB / MongoDB Atlas via the native driver and Mongoose models
- Better Auth with email/password and optional Google login
- JWT access tokens verified against Better Auth's JWKS endpoint
- Stripe Checkout test mode with server-side payment confirmation (optional webhooks)
- ImgBB server-side image upload

All API routes are defined inline in `src/app.ts`, with a comment above each endpoint.

## Local setup

```bash
npm install
copy .env.example .env      # Windows
# cp .env.example .env      # macOS/Linux
npm run dev                 # http://localhost:5000
```

If `MONGODB_URI` is blank in development, the API starts an in-memory MongoDB and seeds demo
data automatically. Data resets on every restart. Set `MONGODB_URI` to keep data.

## Scripts

```bash
npm run dev        # tsx watch src/server.ts
npm start          # tsx src/server.ts
npm run typecheck  # tsc --noEmit
npm run seed       # seed only when the database has no users
npm run seed:force # reset and seed demo data
```

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `PORT` | No | API port. Defaults to `5000`. |
| `NODE_ENV` | Yes | `development` or `production`. |
| `API_URL` | Yes | Public API origin (JWT issuer/audience and Better Auth base URL). |
| `CLIENT_URL` | Yes | Frontend origin for CORS and Better Auth. Comma-separated origins are supported. |
| `MONGODB_URI` | Production only | MongoDB connection string. Blank uses the dev in-memory database. |
| `BETTER_AUTH_SECRET` | Yes | Long random secret (`openssl rand -base64 32`). |
| `BETTER_AUTH_URL` | Recommended | Same base URL as `API_URL`. |
| `GOOGLE_CLIENT_ID` | No | Google OAuth client ID. |
| `GOOGLE_CLIENT_SECRET` | No | Google OAuth client secret. |
| `STRIPE_SECRET_KEY` | Premium checkout | Stripe test secret, e.g. `sk_test_...`. |
| `STRIPE_WEBHOOK_SECRET` | Optional | Webhook signing secret, e.g. `whsec_...`. Only for immediate webhook confirmation. |
| `IMGBB_API_KEY` | Recommended | ImgBB API key. Without it (or if ImgBB rejects the key) images are stored in MongoDB and served by `GET /api/uploads/:id` instead. |
| `AUTO_SEED` | No | Set to `false` to disable automatic development seeding. |

## Demo accounts

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@wedplan.com` | `Admin@123` |
| Vendor (Premium) | `vendor@wedplan.com` | `Vendor@123` |
| Vendor (Free) | `vendor2@wedplan.com` | `Vendor@123` |
| Customer | `customer@wedplan.com` | `Customer@123` |

Admin accounts are created only by the seed script. Public sign-up accepts `customer` and
`vendor` only.

## Payment integration

The default flow is real Stripe Checkout in test mode. Set `PAYMENT_MODE=stripe` in `.env` and
`NEXT_PUBLIC_PAYMENT_MODE=stripe` in `frontend/.env.local`, then add
`STRIPE_SECRET_KEY=sk_test_...` to `.env`.

1. The Premium button calls the Next.js route handler `POST /api/checkout_session`.
2. That route records a pending transaction through `POST /api/subscriptions/pending` and creates
   the Stripe Checkout session. Premium is not granted here.
3. Stripe redirects to `/payment/success`, which polls
   `GET /api/subscriptions/checkout/:sessionId`.
4. If the transaction is still pending, the API retrieves the session from Stripe and activates
   30 days of Premium only when `payment_status` is `paid`.

A webhook is **not** required. If `STRIPE_WEBHOOK_SECRET` is configured, verified
`checkout.session.completed` / `checkout.session.async_payment_succeeded` events also grant
Premium.

To use the built-in demo instead, set `PAYMENT_MODE=demo`; the internal `/payment/demo` page calls
`POST /api/subscriptions/demo/complete` and no real money moves.

The integration seams are marked with `TODO (Backend API)` and `TODO (Payment integration)`
comments in `src/`.

## API overview

| Method | Endpoint | Access |
| --- | --- | --- |
| GET | `/api/health` | Public |
| GET | `/api/services` | Public approved and active services |
| GET | `/api/services/:id` | Signed-in users |
| GET | `/api/services/mine` | Vendor |
| POST / PATCH / DELETE | `/api/services` and `/api/services/:id` | Vendor (own records) |
| POST | `/api/bookings` | Customer |
| GET | `/api/bookings/mine` | Customer |
| GET | `/api/bookings/vendor` | Vendor |
| PATCH | `/api/bookings/:id/cancel` | Customer (pending only) |
| PATCH | `/api/bookings/:id/status` | Vendor (pending only) |
| GET / PATCH | `/api/users/me` | Signed-in user |
| POST | `/api/uploads` | Public image upload (ImgBB, or MongoDB fallback) |
| GET | `/api/uploads/:id` | Serves images stored by the fallback |
| POST | `/api/subscriptions/pending` | Vendor (used by the Next.js Stripe checkout route) |
| POST | `/api/subscriptions/demo/start` | Vendor (demo mode) |
| POST | `/api/subscriptions/demo/complete` | Vendor (own demo transaction) |
| POST | `/api/subscriptions/demo/cancel` | Vendor (own demo transaction) |
| POST | `/api/subscriptions/checkout` | Vendor (Stripe mode) |
| GET | `/api/subscriptions/checkout/:sessionId` | Vendor (own transaction) |
| POST | `/api/webhooks/stripe` | Stripe signature only |
| GET | `/api/admin/stats`, `/users`, `/services`, `/transactions` | Admin |
| PATCH | `/api/admin/users/:id/block` | Admin |
| PATCH | `/api/admin/services/:id/status` | Admin |
| DELETE | `/api/admin/services/:id` | Admin |

## Deployment

Deploys to Vercel with zero configuration for Express. Vercel detects the Express app in
`src/app.ts` and runs it as a single serverless function. That module connects to MongoDB once per
cold start (before Better Auth loads), and `vercel.json` pins the Express preset and install command.

- Root directory: repository root
- Framework preset: Express
- Health check: `/api/health`
- Set all required variables, point `MONGODB_URI` at MongoDB Atlas, set `API_URL` to the deployed
  API URL, and set `CLIENT_URL` to the deployed frontend URL.
- Google sign-in: in Google Cloud Console → Credentials → your OAuth 2.0 Client, add
  `YOUR_API_URL/api/auth/callback/google` as an Authorized redirect URI and the frontend origin as
  an Authorized JavaScript origin. If the OAuth consent screen is in Testing mode, add each Google
  account as a test user. Without the matching redirect URI Google shows
  `Error 400: redirect_uri_mismatch`.
- Set `PAYMENT_MODE=stripe` (default) and `STRIPE_SECRET_KEY` for Stripe Checkout.
- A webhook is optional. To add one, use the production endpoint
  `https://YOUR-API-DOMAIN/api/webhooks/stripe` for `checkout.session.completed`,
  `checkout.session.async_payment_succeeded`, `checkout.session.expired`, and
  `checkout.session.async_payment_failed`.

Repository: https://github.com/ibtesammahid/WedPlan-Backend
