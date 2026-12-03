# WedPlan Backend

TypeScript API for WedPlan, a role-based wedding services marketplace.

## Stack

- Express 5 + TypeScript (run with `tsx`)
- MongoDB / MongoDB Atlas via the native driver and Mongoose models
- Better Auth with email/password and optional Google login
- JWT access tokens verified against Better Auth's JWKS endpoint
- Stripe Checkout test mode with signature-verified webhooks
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
| `STRIPE_WEBHOOK_SECRET` | Premium checkout | Webhook signing secret, e.g. `whsec_...`. |
| `IMGBB_API_KEY` | Image uploads | ImgBB API key. Uploads return HTTP 503 without it. |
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

The project defaults to a **built-in demo checkout** so the Premium flow works without Stripe.
Set `PAYMENT_MODE=demo` in `.env` (and `NEXT_PUBLIC_PAYMENT_MODE=demo` in
`frontend/.env.local`).

1. The Premium button calls the Next.js route handler `POST /api/checkout_session`.
2. Demo mode creates a pending transaction through `POST /api/subscriptions/demo/start` and
   returns the internal `/payment/demo` page.
3. The demo card form calls `POST /api/subscriptions/demo/complete`, which marks the transaction
   successful and grants 30 days of Premium. No real money moves.

To use real Stripe test mode instead, set `PAYMENT_MODE=stripe`, add
`STRIPE_SECRET_KEY=sk_test_...` to `.env`, forward webhooks with
`stripe listen --forward-to localhost:5000/api/webhooks/stripe`, and add the printed
`whsec_...` value as `STRIPE_WEBHOOK_SECRET`. In Stripe mode, Premium is granted only when the
signature-verified webhook marks the transaction as successful.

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
| POST | `/api/uploads` | Public image upload to ImgBB |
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

- Build command: `npm install`
- Start command: `npm start`
- Health check: `/api/health`
- Set all required variables, point `MONGODB_URI` at MongoDB Atlas, set `API_URL` to the deployed
  API URL, and set `CLIENT_URL` to the deployed frontend URL.
- Set `PAYMENT_MODE=demo` for the built-in demo checkout (no Stripe keys needed).
- Only for Stripe mode, add the production webhook at
  `https://YOUR-API-DOMAIN/api/webhooks/stripe` for `checkout.session.completed`,
  `checkout.session.async_payment_succeeded`, `checkout.session.expired`, and
  `checkout.session.async_payment_failed`.

Repository: https://github.com/ibtesammahid/WedPlan-Backend
