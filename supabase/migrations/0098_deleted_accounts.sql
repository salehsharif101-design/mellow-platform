-- A record of deleted accounts, for the admin panel. Account deletion is a
-- hard delete (api/delete-account.js and api/admin.js remove the rows and
-- the auth user), so without this nothing says who left or when. Written
-- and read only by those two functions through the service role key.
--
-- user_id deliberately has no foreign key: the user it names is gone.

create table public.deleted_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  email text,
  name text,
  account_type text,
  deleted_by text not null check (deleted_by in ('self', 'admin')),
  deleted_at timestamptz not null default now()
);

create index on public.deleted_accounts (deleted_at);

-- No policies, and no grant to anon or authenticated (see migration 0085):
-- browsers can't reach this table at all.
alter table public.deleted_accounts enable row level security;

revoke all on public.deleted_accounts from anon, authenticated;
grant select, insert, update, delete on public.deleted_accounts to service_role;
