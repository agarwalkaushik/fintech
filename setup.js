#!/usr/bin/env node
/**
 * FinTracker Setup Script
 * Runs schema + seed on Supabase, then deploys to Vercel.
 *
 * Usage:
 *   node setup.js
 *
 * You'll be prompted for your Supabase URL + anon key.
 */

const https  = require('https')
const readline = require('readline')
const { execSync } = require('child_process')

// ── Prompt helper ──────────────────────────────────────────────────────────
async function ask(question, hidden = false) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  return new Promise(resolve => {
    if (hidden) process.stdout.write(question)
    rl.question(hidden ? '' : question, answer => {
      rl.close()
      if (hidden) process.stdout.write('\n')
      resolve(answer.trim())
    })
  })
}

// ── Supabase REST SQL executor ─────────────────────────────────────────────
function runSQL(supabaseUrl, serviceKey, sql) {
  return new Promise((resolve, reject) => {
    const url = new URL('/rest/v1/rpc/query', supabaseUrl)
    // Use the SQL via Supabase's pg endpoint
    const pgUrl = new URL('/pg', supabaseUrl.replace('supabase.co', 'supabase.co'))

    // Use direct SQL endpoint
    const body = JSON.stringify({ query: sql })
    const options = {
      hostname: new URL(supabaseUrl).hostname,
      path: '/rest/v1/',
      method: 'POST',
    }

    // Actually use the correct Supabase SQL API
    const apiUrl = new URL(supabaseUrl)
    const reqOptions = {
      hostname: apiUrl.hostname,
      port: 443,
      path: '/rest/v1/rpc/exec_sql',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': serviceKey,
        'Authorization': `Bearer ${serviceKey}`,
      }
    }

    const bodyStr = JSON.stringify({ sql })
    reqOptions.headers['Content-Length'] = Buffer.byteLength(bodyStr)

    const req = https.request(reqOptions, res => {
      let data = ''
      res.on('data', c => data += c)
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data)
          if (res.statusCode >= 400) {
            reject(new Error(parsed.message || parsed.error || data))
          } else {
            resolve(parsed)
          }
        } catch {
          if (res.statusCode >= 400) reject(new Error(data))
          else resolve(data)
        }
      })
    })
    req.on('error', reject)
    req.write(bodyStr)
    req.end()
  })
}

// Better: use Supabase's management API for SQL
function runSQLDirect(supabaseUrl, serviceKey, sql) {
  return new Promise((resolve, reject) => {
    const apiUrl = new URL(supabaseUrl)
    // Extract project ref from URL (xxxx.supabase.co)
    const projectRef = apiUrl.hostname.split('.')[0]

    const bodyStr = JSON.stringify({ query: sql })
    const reqOptions = {
      hostname: 'api.supabase.com',
      port: 443,
      path: `/v1/projects/${projectRef}/database/query`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${serviceKey}`,
        'Content-Length': Buffer.byteLength(bodyStr),
      }
    }

    const req = https.request(reqOptions, res => {
      let data = ''
      res.on('data', c => data += c)
      res.on('end', () => {
        if (res.statusCode >= 400) {
          try { reject(new Error(JSON.parse(data).message || data)) }
          catch { reject(new Error(`HTTP ${res.statusCode}: ${data}`)) }
        } else {
          resolve(data)
        }
      })
    })
    req.on('error', reject)
    req.write(bodyStr)
    req.end()
  })
}

// ── SQL ────────────────────────────────────────────────────────────────────
const SCHEMA = `
create extension if not exists "pgcrypto";
create table if not exists transactions (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  payment_mode text not null,
  category text not null,
  details text not null,
  amount numeric(12,2) not null,
  notes text default '',
  expense_type text default '',
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  deleted_at timestamptz default null
);
create index if not exists idx_tx_date on transactions(date);
create index if not exists idx_tx_exp  on transactions(expense_type);
create index if not exists idx_tx_cat  on transactions(category);
create table if not exists accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  type text not null check (type in ('Savings','Credit Card','Wallet','Receivable')),
  opening_balance numeric(12,2) not null default 0,
  baseline_date date not null default '2026-05-22',
  notes text default '',
  sort_order integer default 99,
  is_active boolean default true,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create table if not exists fixed_expenses (
  id uuid primary key default gen_random_uuid(),
  label text not null,
  amount numeric(12,2) not null,
  item_type text not null check (item_type in ('expense','receipt')),
  sort_order integer default 99,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create or replace function update_updated_at() returns trigger as $$
begin new.updated_at = now(); return new; end; $$ language plpgsql;
create or replace trigger trg_tx_upd before update on transactions for each row execute function update_updated_at();
create or replace trigger trg_acc_upd before update on accounts for each row execute function update_updated_at();
create or replace view v_tag_totals as
  select expense_type, count(*) as txn_count, sum(amount) as total,
  sum(case when amount>0 then amount else 0 end) as spend,
  sum(case when amount<0 then amount else 0 end) as credits
  from transactions where deleted_at is null group by expense_type;
create or replace view v_category_totals as
  select category, expense_type, count(*) as txn_count, sum(amount) as total
  from transactions where deleted_at is null group by category, expense_type order by sum(amount) desc;
create or replace view v_account_balances as
  select a.id,a.name,a.type,a.opening_balance,a.baseline_date,a.notes,a.sort_order,
  coalesce((select sum(t.amount) from transactions t where t.payment_mode=a.name and t.date>a.baseline_date and t.deleted_at is null),0) as post_baseline_impact,
  a.opening_balance - coalesce((select sum(t.amount) from transactions t where t.payment_mode=a.name and t.date>a.baseline_date and t.deleted_at is null),0) as revised_balance
  from accounts a where a.is_active=true order by a.sort_order,a.name;
create or replace function get_distinct_values(col_name text) returns table(value text) as $$
begin return query execute format('select distinct %I::text from transactions where deleted_at is null and %I is not null and %I != '''' order by 1',col_name,col_name,col_name); end; $$ language plpgsql;
`

const ACCOUNTS_FIXED = `
insert into accounts (name,type,opening_balance,baseline_date,notes,sort_order) values
('Kotak','Savings',97292,'2026-05-22','',1),
('HDFC','Savings',42191,'2026-05-22','',2),
('HDFC Neu','Credit Card',-10365,'2026-05-22','',10),
('HDFC Mil','Credit Card',-9813,'2026-05-22','',11),
('ICICI CC','Credit Card',-3227,'2026-05-22','',12),
('HDFC Inf','Credit Card',0,'2026-05-22','',13),
('Amex','Credit Card',-1893,'2026-05-22','',14),
('Kotak CC','Credit Card',0,'2026-05-22','',15),
('Swiggy Wallet','Wallet',8774,'2026-05-22','',20),
('Amazon Wallet','Wallet',6351,'2026-05-22','',21),
('Uber Wallet','Wallet',3679,'2026-05-22','',22),
('Zepto Wallet','Wallet',2000,'2026-05-22','',23),
('Kavita Zepto Wallet','Wallet',2000,'2026-05-22','',24),
('Rapido Wallet','Wallet',556,'2026-05-22','',25),
('Neu Wallet','Wallet',77,'2026-05-22','',26),
('BigBasket Wallet','Wallet',20,'2026-05-22','',27),
('Zomato Wallet','Wallet',0,'2026-05-22','',28),
('AK Repayment','Receivable',34419,'2026-05-22','Ajay 13777 Abhishek 20321 Batra 321',30),
('G Repayment','Receivable',93949,'2026-05-22','',31)
on conflict (name) do nothing;
insert into fixed_expenses (label,amount,item_type,sort_order) values
('Rent',52000,'expense',1),('G',15000,'expense',2),('House Help',30000,'expense',3),
('Wifi',825,'expense',4),('SIP',13000,'expense',5),('SIPE',57000,'expense',6),
('SD',-55000,'receipt',10),('N',-28500,'receipt',11)
on conflict do nothing;
`

// Read transactions from JSON file
const fs = require('fs')
const path = require('path')

function buildInsert(batch) {
  const vals = batch.map(r => {
    const esc = s => (s||'').replace(/'/g, "''")
    return `('${r.date}','${esc(r.payment_mode)}','${esc(r.category)}','${esc(r.details)}',${r.amount},'${esc(r.notes||'')}','${esc(r.expense_type||'')}')`
  }).join(',\n')
  return `insert into transactions (date,payment_mode,category,details,amount,notes,expense_type) values\n${vals}\non conflict do nothing;`
}

// ── Main ───────────────────────────────────────────────────────────────────
async function main() {
  console.log('\n🚀 FinTracker Setup\n' + '─'.repeat(40))
  console.log('This script will:')
  console.log('  1. Create schema on Supabase')
  console.log('  2. Load 162 transactions + accounts')
  console.log('  3. Deploy to Vercel\n')

  const supabaseUrl = await ask('Supabase project URL (https://xxxx.supabase.co): ')
  const serviceKey  = await ask('Service role key (Settings → API → service_role): ')

  if (!supabaseUrl.includes('supabase.co')) {
    console.error('❌ URL should look like: https://xxxx.supabase.co')
    process.exit(1)
  }

  console.log('\n📋 Step 1: Creating schema…')
  try {
    await runSQLDirect(supabaseUrl, serviceKey, SCHEMA)
    console.log('  ✅ Tables, views, functions created')
  } catch (err) {
    console.error('  ❌ Schema error:', err.message)
    console.log('\n  💡 Alternative: paste schema.sql into Supabase SQL Editor manually')
    process.exit(1)
  }

  console.log('\n📦 Step 2: Loading data…')
  const txFile = path.join(__dirname, 'transactions_data.json')
  if (!fs.existsSync(txFile)) {
    console.error('  ❌ transactions_data.json not found. Run from the fintracker/ folder.')
    process.exit(1)
  }
  const txns = JSON.parse(fs.readFileSync(txFile, 'utf8'))

  // Split into batches of 50
  const BATCH = 50
  for (let i = 0; i < txns.length; i += BATCH) {
    const batch = txns.slice(i, i + BATCH)
    const sql = buildInsert(batch)
    await runSQLDirect(supabaseUrl, serviceKey, sql)
    console.log(`  ✅ Transactions ${i+1}–${Math.min(i+BATCH, txns.length)} inserted`)
  }

  try {
    await runSQLDirect(supabaseUrl, serviceKey, ACCOUNTS_FIXED)
    console.log('  ✅ 19 accounts + 8 fixed expenses inserted')
  } catch (err) {
    console.error('  ⚠ Accounts warning:', err.message)
  }

  console.log('\n🌐 Step 3: Vercel deployment…')
  // Write .env.local
  const envContent = `VITE_SUPABASE_URL=${supabaseUrl}\nVITE_SUPABASE_ANON_KEY=REPLACE_WITH_ANON_KEY\n`
  fs.writeFileSync(path.join(__dirname, '.env.local'), envContent)
  console.log('  ✅ .env.local created (update VITE_SUPABASE_ANON_KEY with your anon key)')

  // Check if vercel CLI is available
  try {
    execSync('vercel --version', { stdio: 'ignore' })
    console.log('  ✅ Vercel CLI found')

    const deploy = await ask('\nDeploy to Vercel now? (y/n): ')
    if (deploy.toLowerCase() === 'y') {
      console.log('  🚀 Deploying… (follow the prompts)')
      execSync('vercel --prod', { stdio: 'inherit', cwd: __dirname })
      console.log('  ✅ Deployed!')
    } else {
      console.log('  ℹ Run `vercel --prod` when ready')
    }
  } catch {
    console.log('  ℹ Vercel CLI not found. Install it: npm i -g vercel')
    console.log('  ℹ Then run: vercel --prod')
  }

  console.log('\n🎉 Setup complete!\n')
  console.log('Next steps:')
  console.log('  1. Update .env.local with your ANON key (not service role key)')
  console.log('  2. Run: vercel --prod')
  console.log('  3. Set env vars in Vercel dashboard → Settings → Environment Variables')
}

main().catch(err => {
  console.error('\n❌ Unexpected error:', err.message)
  process.exit(1)
})
