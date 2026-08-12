# Backend (BE)

| Folder | Purpose |
|--------|---------|
| `api/` | Express REST API — **main backend** |
| `supabase/` | Database migrations for new Supabase project |

## Setup

See root [SETUP.md](../SETUP.md).

```sh
cd BE
supabase link --project-ref YOUR_PROJECT_REF
supabase db push

cd api
cp .env.example .env   # add Supabase service role key
npm install
npm run dev
```

API runs on http://localhost:3001

Razorpay payments handled in `api/` — no edge functions needed.
