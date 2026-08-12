# BACK HEAD CLUB API

Express REST API. See [../README.md](../README.md) for setup.

## Dev

```sh
npm install
cp .env.example .env
npm run dev
```

## Structure

```
src/
├── index.ts          # Entry
├── app.ts            # Express setup + route mount
├── config.ts         # Env vars
├── lib/
│   ├── supabase.ts   # Supabase admin client
│   └── errors.ts     # ApiError + asyncHandler
├── middleware/
│   └── auth.ts       # JWT verify + admin guard
└── routes/
    ├── settings.ts   # Public site settings
    ├── events.ts     # Public events
    ├── registrations.ts
    ├── payments.ts   # Razorpay
    └── admin.ts      # All admin CRUD
```

## Auth flow

1. User logs in via Supabase Auth in FE
2. FE sends `Authorization: Bearer <jwt>` on admin routes
3. API verifies JWT + checks `user_roles` table for `admin`

Public routes need no token.
