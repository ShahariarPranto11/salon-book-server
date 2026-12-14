# SalonBook — Express.js & MongoDB REST API (Server)

**Live Backend API:** https://salon-book-server-henna.vercel.app  
**Health Check:** https://salon-book-server-henna.vercel.app/health  
**Live Frontend App:** https://salon-book-client-rho.vercel.app  
**Frontend Repository:** https://github.com/ShahariarPranto11/salon-book-client

The backend REST API for **SalonBook**, built with **Node.js**, **Express 5**, **MongoDB**, **Better Auth JWKS (`jose`)**, **Stripe Checkout & Webhooks**, and **ImgBB** (`multer`) using a clean, readable architecture.

---

## Project Structure

```text
salon-book-server/
├── index.js                 # Express app setup, CORS, Stripe raw-body webhook, route mounting, Vercel export
├── db.js                    # Shared MongoDB connection ("salon-book") & database indexes
├── vercel.json              # Vercel Serverless Function configuration
├── middleware/
│   └── auth.js              # Better Auth JWKS JWT verification (verifyToken, verifyAdmin, verifyCustomer)
└── routes/
    ├── users.js             # User profile & Admin user management (list, block, unblock)
    ├── services.js          # Public active services (search/filter/sort/paginate) & Admin CRUD
    ├── appointments.js      # Customer booking & cancel + Admin list, confirm, cancel
    ├── admin.js             # Admin dashboard KPIs, revenue, recent bookings, transactions
    ├── uploads.js           # ImgBB image upload proxy (service & profile images)
    └── payments.js          # Stripe Checkout, server-side session verification, & webhook handler
```

---

## Security & Data Integrity Highlights

- **Better Auth JWT / JWKS Verification:** Verifies `Authorization: Bearer <token>` signatures and expiration against Better Auth's `/api/auth/jwks` endpoint using `jose`, then looks up the **live** user document in MongoDB's `"user"` collection.
- **Strict Role & Blocked-User Enforcement:** `verifyAdmin` and `verifyCustomer` enforce server-side roles; blocked users (`isBlocked: true`) are immediately denied (`403 Forbidden`) on all protected routes.
- **Duplicate Booking Prevention:** Enforced both in route checks and atomically at the database level via MongoDB's partial unique index `unique_active_appointment_slot` on `(serviceId, appointmentDate, timeSlot)` for `pending`/`confirmed` bookings.
- **Trusted Pricing:** Appointment `servicePrice` is always snapshotted from MongoDB's `services` collection on creation — never trusted from client payloads.
- **Stripe Payment Security:** Uses `express.raw()` for webhook signature verification (`stripe.webhooks.constructEvent`), server-side `stripe.checkout.sessions.retrieve()` verification, and idempotent `transactions` recording (`unique_stripe_session_id` index).
- **Safe Image Uploads:** Keeps `IMGBB_API_KEY` strictly server-side, enforces a 5 MB size limit, checks MIME types, and validates image **magic bytes** (JPEG, PNG, WebP, GIF).

---

## API Endpoints Overview

### Health & Auth Checks
| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` or `/api/health` | Public | Server & MongoDB ping check |
| `GET` | `/api/auth/me` | Authenticated | Verify JWT and return live user |

### Users (`/api/users`)
| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/users/me` | Authenticated | Get logged-in user's profile |
| `PATCH` | `/api/users/me` | Authenticated | Update permitted fields (`name`, `image`) |
| `GET` | `/api/users` | Admin | List users with search, role, status filters & summary |
| `GET` | `/api/users/:id` | Admin / Self | View user details |
| `PATCH` | `/api/users/:id/block` | Admin | Block a customer account |
| `PATCH` | `/api/users/:id/unblock` | Admin | Unblock a customer account |

### Services (`/api/services`)
| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/services` | Public | Browse active services (`search`, `category`, `sort`, `page`, `limit`) |
| `GET` | `/api/services/:id` | Public | Get single active service details |
| `GET` | `/api/services/admin` | Admin | List all services (active + inactive) with summary |
| `POST` | `/api/services` | Admin | Create a new service |
| `PATCH` | `/api/services/:id` | Admin | Update an existing service |
| `PATCH` | `/api/services/:id/status` | Admin | Activate or deactivate a service |
| `DELETE` | `/api/services/:id` | Admin | Delete a service |

### Appointments (`/api/appointments`)
| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/appointments` | Customer | Create booking (`pending`, `unpaid`, server-side price) |
| `GET` | `/api/appointments/my` | Customer | List logged-in customer's appointments |
| `GET` | `/api/appointments/admin` | Admin | List all appointments with filters & summary |
| `GET` | `/api/appointments/:id` | Owner / Admin | View single appointment details |
| `PATCH` | `/api/appointments/:id/confirm` | Admin | Confirm a `pending` appointment |
| `PATCH` | `/api/appointments/:id/cancel` | Owner / Admin | Customer cancels own `pending`; Admin cancels `pending`/`confirmed` |

### Admin Dashboard, Uploads & Stripe Payments
| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/admin/stats` | Admin | Dashboard KPIs, verified revenue & 5 recent bookings |
| `GET` | `/api/admin/transactions` | Admin | Verified Stripe transactions list & revenue summary |
| `POST` | `/api/uploads/service-image` | Admin | Upload service image (`FormData` field: `image`) to ImgBB |
| `POST` | `/api/uploads/profile-image` | Authenticated | Upload & save profile photo to ImgBB + MongoDB |
| `POST` | `/api/appointments/:id/pay` | Customer (Owner) | Create Stripe Checkout Session for confirmed booking |
| `POST` | `/api/payments/checkout` | Customer (Owner) | Create Stripe Checkout Session (`{ appointmentId }`) |
| `POST` | `/api/payments/verify-session` | Customer (Owner) | Verify completed Checkout Session directly with Stripe |
| `POST` | `/api/payments/webhook` | Stripe Webhook | Raw-body verified webhook updating `paymentStatus` & `transactions` |

---

## Environment Variables

Create a `.env` file in the root of `salon-book-server` (see `.env.example`, never commit `.env`):

```env
PORT=5000
DB_URI=your_mongodb_connection_string
CLIENT_URL=http://localhost:3000
BETTER_AUTH_URL=http://localhost:3000
IMGBB_API_KEY=your_imgbb_api_key
STRIPE_SECRET_KEY=sk_test_your_stripe_secret_key
STRIPE_WEBHOOK_SECRET=whsec_your_stripe_webhook_secret
```

---

## Running Locally

```bash
# 1. Install dependencies
npm install

# 2. Start in development mode (auto-reload with nodemon)
npm run dev

# 3. Start in production mode
npm start
```

### Optional: Forward Local Stripe Webhooks
```bash
stripe listen --forward-to http://localhost:5000/api/payments/webhook
```
