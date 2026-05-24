-- =============================================
-- FINTRACKER SCHEMA (FIXED)
-- Paste entire contents into Supabase SQL Editor and click Run
-- =============================================

-- Enable UUID generation
create extension if not exists "pgcrypto";

-- ── TRANSACTIONS ──────────────────────────────
create table if not exists transactions (
  id            uuid primary key default gen_random_uuid(),
  date          date not null,
  payment_mode  text not null,
  category      text not null,
  details       text not null,
  amount        numeric(12,2) not null,
  notes         text default '',
  expense_type  text default '',
  created_at    timestamptz default now(),
  updated_at    timestamptz default now(),
  deleted_at    timestamptz default null
);

create index if not exists idx_transactions_date         on transactions(date);
create index if not exists idx_transactions_expense_type on transactions(expense_type);
create index if not exists idx_transactions_category     on transactions(category);
create index if not exists idx_transactions_deleted      on transactions(deleted_at) where deleted_at is null;

-- Auto-update updated_at
create or replace function update_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

create or replace trigger trg_transactions_updated_at
  before update on transactions
  for each row execute function update_updated_at();

-- ── ACCOUNTS ──────────────────────────────────
create table if not exists accounts (
  id               uuid primary key default gen_random_uuid(),
  name             text not null unique,
  type             text not null check (type in ('Savings','Credit Card','Wallet','Receivable')),
  opening_balance  numeric(12,2) not null default 0,
  baseline_date    date not null default '2026-05-22',
  notes            text default '',
  sort_order       integer default 99,
  is_active        boolean default true,
  created_at       timestamptz default now(),
  updated_at       timestamptz default now()
);

create or replace trigger trg_accounts_updated_at
  before update on accounts
  for each row execute function update_updated_at();

-- ── FIXED EXPENSES ────────────────────────────
create table if not exists fixed_expenses (
  id         uuid primary key default gen_random_uuid(),
  label      text not null,
  amount     numeric(12,2) not null,
  item_type  text not null check (item_type in ('expense','receipt')),
  sort_order integer default 99,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create or replace trigger trg_fixed_expenses_updated_at
  before update on fixed_expenses
  for each row execute function update_updated_at();

-- ── VIEWS ─────────────────────────────────────

create or replace view v_transactions as
  select * from transactions
  where deleted_at is null
  order by date desc, created_at desc;

create or replace view v_tag_totals as
  select
    expense_type,
    count(*) as txn_count,
    sum(amount) as total,
    sum(case when amount > 0 then amount else 0 end) as spend,
    sum(case when amount < 0 then amount else 0 end) as credits
  from transactions
  where deleted_at is null
  group by expense_type;

create or replace view v_category_totals as
  select
    category,
    expense_type,
    count(*) as txn_count,
    sum(amount) as total
  from transactions
  where deleted_at is null
  group by category, expense_type
  order by sum(amount) desc;

create or replace view v_account_balances as
  select
    a.id,
    a.name,
    a.type,
    a.opening_balance,
    a.baseline_date,
    a.notes,
    a.sort_order,
    coalesce(
      (select sum(t.amount)
       from transactions t
       where t.payment_mode = a.name
         and t.date > a.baseline_date
         and t.deleted_at is null),
      0
    ) as post_baseline_impact,
    a.opening_balance - coalesce(
      (select sum(t.amount)
       from transactions t
       where t.payment_mode = a.name
         and t.date > a.baseline_date
         and t.deleted_at is null),
      0
    ) as revised_balance
  from accounts a
  where a.is_active = true
  order by a.sort_order, a.name;

-- ── FUNCTIONS ─────────────────────────────────

create or replace function get_distinct_values(col_name text)
returns table(value text) as $$
begin
  return query execute format(
    'select distinct %I::text from transactions where deleted_at is null and %I is not null and %I != '''' order by 1',
    col_name, col_name, col_name
  );
end;
$$ language plpgsql;

create or replace function get_net_balance()
returns numeric as $$
  select coalesce(sum(
    a.opening_balance - coalesce(
      (select sum(t.amount) from transactions t
       where t.payment_mode = a.name
         and t.date > a.baseline_date
         and t.deleted_at is null),
      0
    )
  ), 0)
  from accounts a
  where a.is_active = true;
$$ language sql;

-- Fixed: no window functions in FILTER clause
create or replace function get_latest_day_summary()
returns table(latest_date date, txn_count bigint, total_amount numeric) as $$
  select
    md.max_date  as latest_date,
    count(*)     as txn_count,
    sum(amount)  as total_amount
  from transactions
  cross join (
    select max(date) as max_date
    from transactions
    where deleted_at is null
  ) md
  where transactions.date = md.max_date
    and transactions.deleted_at is null
  group by md.max_date;
$$ language sql;

select 'Schema created successfully' as status;
