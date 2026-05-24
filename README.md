# FinTracker — May 2026

Personal finance dashboard. Built with React + Vite + Supabase, hosted on Vercel.

---

## Setup (3 steps, ~15 minutes)

### Step 1 — Supabase database

1. Go to [supabase.com](https://supabase.com) → open your project
2. Click **SQL Editor** in the left sidebar
3. Paste contents of `schema.sql` → click **Run** (creates all tables, views, functions)
4. Paste contents of `seed.sql` → click **Run** (loads 162 transactions + accounts + fixed expenses)
5. Go to **Settings → API** → copy:
   - **Project URL** (e.g. `https://xxxx.supabase.co`)
   - **anon / public** key

### Step 2 — Local setup

```bash
# Clone / copy this folder
cd fintracker

# Install dependencies
npm install

# Create environment file
cp .env.example .env.local

# Edit .env.local and fill in your Supabase values:
# VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
# VITE_SUPABASE_ANON_KEY=your_anon_key

# Run locally
npm run dev
```

Open `http://localhost:5173`

### Step 3 — Deploy to Vercel

```bash
# Install Vercel CLI (once)
npm install -g vercel

# Deploy
vercel

# Vercel will ask for your project name, then ask:
# "Build Command" → npm run build  (already set in vercel.json)
# "Output Directory" → dist        (already set)

# Add environment variables in Vercel dashboard:
# Project → Settings → Environment Variables
# Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
```

Your app is now live at `https://your-app.vercel.app`

---

## Important: account name matching

The balance tracker calculates post-baseline impact by matching `transactions.payment_mode`
to `accounts.name` exactly. If you ever rename a payment mode, also update the account name
in Supabase:

```sql
update accounts set name = 'New Name' where name = 'Old Name';
```

---

## Adding a new month

1. Update opening balances in `accounts` table to end-of-month actuals
2. Update `baseline_date` to the new freeze date
3. The dashboard will auto-calculate from there

---

## Data model

| Table | Purpose |
|-------|---------|
| `transactions` | All 162+ transaction rows (soft-deleteable) |
| `accounts` | 19 accounts with 22-May EOD opening balances |
| `fixed_expenses` | 8 rows: Rent, G, House Help, SIP, SIPE, Wifi + SD/N receipts |

| View | Returns |
|------|---------|
| `v_transactions` | Active (non-deleted) transactions, newest first |
| `v_tag_totals` | Spend/credit totals by expense type |
| `v_category_totals` | Totals by category |
| `v_account_balances` | Opening + post-baseline impact + revised balance per account |

---

## Security note

This app uses the Supabase **anon key** with no authentication. This means the URL
is publicly accessible. For personal use this is fine (no one knows your URL).
To add a password, enable Supabase Auth and add Row Level Security policies.
