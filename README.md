# Amaris Boutique: Website

Next.js 15 (App Router) · TypeScript · Tailwind · Postgres · Razorpay · Cloudinary · Coolify

- Project brief: [CLAUDE.md](CLAUDE.md)
- Code map: [docs/STRUCTURE.md](docs/STRUCTURE.md)
- **Going live: [docs/DEPLOY.md](docs/DEPLOY.md)**

## Run on this computer

1. `npm install`
2. `cp .env.example .env.local`; set `ADMIN_EMAIL`, `ADMIN_PASSWORD` (10+ characters) and `ADMIN_SESSION_SECRET` (32+).
3. `npm run dev` → http://localhost:3000 and http://localhost:3000/admin

Without `DATABASE_URL` the data is a local file (`.data/dev-store.json`, not in git) filled with sample products, orders
and customers; online payment is then a test. `npm run dev:reset` starts it again. It refuses to run in production.
With `DATABASE_URL` (and `DATA_BACKEND` empty or `postgres`) the same code uses Postgres; tables are made at first start.

- `npm run check:admin`: every admin action and API route verifies the admin session
- `npm test`: notification tests (nothing is really sent)
- `npm run preview`: fast production-mode preview on the local file
