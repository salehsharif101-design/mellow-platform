-- Emails Resend refused (the daily limit's 429, or any other non-2xx), kept
-- so api/cron/retry-failed-emails.js can send them again. Written and read
-- only by api/ functions through the service role key.
--
-- payload is the request exactly as it was sent to Resend (from, to, subject,
-- html), so a retry is the same email. The html can hold private links (team
-- invites, video answer links), so browsers get no access at all.

create table public.failed_emails (
  id uuid primary key default gen_random_uuid(),
  recipient_email text not null,
  subject text not null,
  email_type text,
  payload jsonb not null,
  error_code text,
  created_at timestamptz not null default now(),
  retried_at timestamptz,
  retried boolean not null default false
);

create index on public.failed_emails (created_at) where not retried;

-- No policies, and no grant to anon or authenticated (see migration 0085).
alter table public.failed_emails enable row level security;

revoke all on public.failed_emails from anon, authenticated;
grant select, insert, update, delete on public.failed_emails to service_role;
