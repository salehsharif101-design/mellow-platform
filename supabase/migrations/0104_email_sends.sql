-- One row per notification email api/email.js has sent, so the same one can't
-- be asked for again. Written only through the service role key. record_key
-- holds ids, and a hash for an invited address, never an address itself.
-- scope is the company, used to limit its team invitations.

create table public.email_sends (
  id uuid primary key default gen_random_uuid(),
  action text not null,
  record_key text not null,
  scope uuid,
  sent_at timestamptz not null default now(),
  unique (action, record_key)
);

create index email_sends_scope_idx on public.email_sends (action, scope, sent_at);

-- No policies, and no grant to anon or authenticated (see migration 0085):
-- browsers can't reach this table at all.
alter table public.email_sends enable row level security;

revoke all on public.email_sends from anon, authenticated;
grant select, insert, delete on public.email_sends to service_role;
