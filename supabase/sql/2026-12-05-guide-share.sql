-- =====================================================================
-- guide-share: Companion Guide share paths (Path 1 book claim, Path 2 invite link)
-- Additive only. Safe to re-run. NFOAA (zojsascliwlqgxcrqqlo) only.
--
-- Everything ships OFF:
--   guide_share_settings.share_mode = 'off'   (global kill switch for both paths)
--   guide_share_settings.book_claim_on = false (Path 1 page closed)
--   guide_share_links.status = 'paused'        (each invite link closed)
--
-- Switches live in this table, not in Edge Function secrets, so they can be
-- flipped with one SQL line and take effect on the next request.
-- =====================================================================

create table if not exists public.guide_share_settings (
  id boolean primary key default true check (id),
  share_mode text not null default 'off' check (share_mode in ('off','test','on')),
  book_claim_on boolean not null default false,
  book_enroll_optin boolean not null default true,   -- Path 1 shows the weekly-email box and honors it
  book_order_no text not null default 'off' check (book_order_no in ('off','optional','required')),
  daily_cap integer not null default 40 check (daily_cap >= 0),      -- guide-share emails per NY day
  mail_budget integer not null default 100 check (mail_budget >= 0), -- shared guide mail budget (guide_mail_sent_today)
  email_per_hour integer not null default 1,
  email_per_day integer not null default 3,
  ip_per_10min integer not null default 5,
  ip_per_day integer not null default 20,
  test_emails text[] not null default '{}',          -- used only when share_mode = 'test'; '*' is a wildcard
  updated_at timestamptz not null default now()
);
insert into public.guide_share_settings (id) values (true) on conflict (id) do nothing;

create table if not exists public.guide_share_links (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code = lower(code) and length(code) between 10 and 40),
  label text not null,                       -- internal only, e.g. 'ro'. Never shown to recipients.
  status text not null default 'paused' check (status in ('active','paused','revoked')),
  max_claims integer check (max_claims is null or max_claims > 0),   -- null = no cap
  expires_at timestamptz,
  enroll_sequence boolean not null default false,  -- true = the weekly-email box is shown and honored
  note text,
  created_at timestamptz not null default now()
);

create table if not exists public.guide_share_claims (
  id uuid primary key default gen_random_uuid(),
  path text not null check (path in ('book','invite')),
  link_id uuid references public.guide_share_links(id) on delete set null,
  email_lower text,
  entitlement_id uuid references public.entitlements(id) on delete set null,
  outcome text not null check (outcome in ('granted','resent','blocked_revoked','capped','unavailable','cooldown','rate_limited','daily_cap','rejected','failed')),
  reject_reason text,
  where_got_it text,
  order_no text,                              -- honor system only, never verified with Amazon
  wants_emails boolean not null default false,
  enrolled boolean not null default false,
  ip_hash text,                               -- sha256(ip + server salt), never the raw IP
  is_test boolean not null default false,
  email_sent_at timestamptz,
  brevo_message_id text,
  created_at timestamptz not null default now()
);
create index if not exists guide_share_claims_ip_idx on public.guide_share_claims (ip_hash, created_at);
create index if not exists guide_share_claims_email_idx on public.guide_share_claims (email_lower, created_at);
create index if not exists guide_share_claims_link_idx on public.guide_share_claims (link_id, outcome);
create index if not exists guide_share_claims_sent_idx on public.guide_share_claims (email_sent_at) where email_sent_at is not null;

alter table public.guide_share_settings enable row level security;
alter table public.guide_share_links    enable row level security;
alter table public.guide_share_claims   enable row level security;
-- No policies: service role only.

-- ---------------------------------------------------------------------
-- Shared guide mail counter now also counts guide-share emails.
-- ---------------------------------------------------------------------
create or replace function public.guide_mail_sent_today()
 returns integer
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select (
    (select count(*)::int from public.guide_email_queue
      where status = 'sent'
        and sent_at >= (date_trunc('day', now() at time zone 'America/New_York') at time zone 'America/New_York'))
    +
    (select count(*)::int from public.guide_backfill_log
      where status = 'sent'
        and sent_at >= (date_trunc('day', now() at time zone 'America/New_York') at time zone 'America/New_York'))
    +
    (select count(*)::int from public.guide_share_claims
      where email_sent_at is not null
        and email_sent_at >= (date_trunc('day', now() at time zone 'America/New_York') at time zone 'America/New_York'))
  );
$function$;

-- ---------------------------------------------------------------------
-- Peek: is this path or link taking requests? Never consumes anything.
-- ---------------------------------------------------------------------
create or replace function public.guide_share_peek(p_path text, p_code text)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  s public.guide_share_settings;
  l public.guide_share_links;
  n int;
begin
  select * into s from public.guide_share_settings where id;
  if s.id is null or s.share_mode = 'off' then
    return jsonb_build_object('usable', false);
  end if;
  if p_path = 'book' then
    return jsonb_build_object('usable', s.book_claim_on, 'optin', s.book_enroll_optin, 'order_no', s.book_order_no);
  end if;
  select * into l from public.guide_share_links where code = lower(coalesce(p_code, ''));
  if l.id is null or l.status <> 'active' or (l.expires_at is not null and l.expires_at <= now()) then
    return jsonb_build_object('usable', false);
  end if;
  if l.max_claims is not null then
    select count(*) into n from public.guide_share_claims where link_id = l.id and outcome = 'granted';
    if n >= l.max_claims then return jsonb_build_object('usable', false); end if;
  end if;
  return jsonb_build_object('usable', true, 'optin', l.enroll_sequence);
end;
$function$;

-- ---------------------------------------------------------------------
-- Request: all gates, limits, entitlement logic in one transaction.
-- Returns { outcome, claim_id, entitlement_id, claim_token, enrolled, is_test }.
-- The Edge Function sends the email only for outcome granted or resent,
-- then stamps email_sent_at / brevo_message_id (or flips outcome to failed).
-- ---------------------------------------------------------------------
create or replace function public.guide_share_request(
  p_path text,
  p_code text,
  p_email text,
  p_name text,
  p_where text,
  p_order_no text,
  p_wants_emails boolean,
  p_ip_hash text,
  p_bot_reason text default null
)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  s public.guide_share_settings;
  l public.guide_share_links;
  v_email text := lower(trim(coalesce(p_email, '')));
  v_name text := nullif(left(trim(coalesce(p_name, '')), 80), '');
  v_outcome text;
  v_reason text;
  v_is_test boolean := false;
  v_link_id uuid;
  v_max_claims int;
  v_optin_allowed boolean := false;
  v_enroll boolean := false;
  v_found_id uuid;
  v_revoked timestamptz;
  v_found_token uuid;
  v_pstatus text;
  v_ent_id uuid;
  v_token uuid;
  v_claim_id uuid;
  v_today timestamptz := (date_trunc('day', now() at time zone 'America/New_York') at time zone 'America/New_York');
  n int;
begin
  if p_path not in ('book','invite') then
    raise exception 'bad path';
  end if;

  -- One request at a time: makes caps, cooldowns and "last slot" checks race free.
  perform pg_advisory_xact_lock(hashtext('guide_share_request'));

  select * into s from public.guide_share_settings where id;

  -- 1. Gates. Closed gates write no row (nothing to rate limit, nothing sent).
  if s.id is null or s.share_mode = 'off' then
    return jsonb_build_object('outcome', 'unavailable');
  end if;
  if p_path = 'book' then
    if not s.book_claim_on then
      return jsonb_build_object('outcome', 'unavailable');
    end if;
    v_optin_allowed := s.book_enroll_optin;
  else
    select * into l from public.guide_share_links where code = lower(coalesce(p_code, ''));
    if l.id is null or l.status <> 'active' or (l.expires_at is not null and l.expires_at <= now()) then
      return jsonb_build_object('outcome', 'unavailable');
    end if;
    v_link_id := l.id;
    v_max_claims := l.max_claims;
    v_optin_allowed := l.enroll_sequence;
  end if;
  v_is_test := (s.share_mode = 'test');

  -- 2. Per-device limits (every attempt row counts, including limited ones).
  select count(*) into n from public.guide_share_claims
    where ip_hash = p_ip_hash and created_at > now() - interval '10 minutes';
  if n >= s.ip_per_10min then
    v_outcome := 'rate_limited';
  else
    select count(*) into n from public.guide_share_claims
      where ip_hash = p_ip_hash and created_at > now() - interval '1 day';
    if n >= s.ip_per_day then v_outcome := 'rate_limited'; end if;
  end if;

  -- 3. Bot traps and test-mode allowlist.
  if v_outcome is null and p_bot_reason is not null then
    v_outcome := 'rejected'; v_reason := p_bot_reason;
  end if;
  if v_outcome is null and v_is_test and not exists (
       select 1 from unnest(s.test_emails) t where v_email like replace(lower(t), '*', '%')) then
    v_outcome := 'rejected'; v_reason := 'test_mode_not_allowlisted';
  end if;

  -- 4. Per-link cap. Checked for everyone, not just new people, so a capped link
  --    answers the same way whether or not the email already has the guide.
  if v_outcome is null and v_max_claims is not null then
    select count(*) into n from public.guide_share_claims where link_id = v_link_id and outcome = 'granted';
    if n >= v_max_claims then v_outcome := 'capped'; end if;
  end if;

  -- 5. Whole-feature daily cap and the shared guide mail budget. Checked before any
  --    per-email logic so everyone gets the same "try tomorrow" answer.
  if v_outcome is null then
    select count(*) into n from public.guide_share_claims
      where outcome in ('granted','resent') and created_at >= v_today;
    if n >= s.daily_cap or public.guide_mail_sent_today() >= s.mail_budget then
      v_outcome := 'daily_cap';
    end if;
  end if;

  -- 6. Per-email cooldown (counts requests that were going to send).
  if v_outcome is null then
    select count(*) into n from public.guide_share_claims
      where email_lower = v_email and outcome in ('granted','resent') and created_at > now() - interval '1 hour';
    if n >= s.email_per_hour then
      v_outcome := 'cooldown';
    else
      select count(*) into n from public.guide_share_claims
        where email_lower = v_email and outcome in ('granted','resent') and created_at > now() - interval '1 day';
      if n >= s.email_per_day then v_outcome := 'cooldown'; end if;
    end if;
  end if;

  -- 7. Entitlement lookup.
  if v_outcome is null then
    select e.id, e.revoked_at, e.claim_token, p.status
      into v_found_id, v_revoked, v_found_token, v_pstatus
      from public.entitlements e
      left join public.preorders p on p.id = e.preorder_id
      where e.email_lower = v_email and e.product = 'companion_guide';
    if v_found_id is not null and (v_revoked is not null or v_pstatus = 'refunded') then
      v_outcome := 'blocked_revoked';   -- never re-granted by an open page, no email
      v_ent_id := v_found_id;
    end if;
  end if;

  -- 8. Resend or grant.
  if v_outcome is null and v_found_id is not null then
    v_outcome := 'resent';
    v_ent_id := v_found_id;
    v_token := v_found_token;
    if v_token is null then
      update public.entitlements set claim_token = gen_random_uuid()
        where id = v_found_id and claim_token is null
        returning claim_token into v_token;
      if v_token is null then
        select claim_token into v_token from public.entitlements where id = v_found_id;
      end if;
    end if;
    -- Existing holders: no new entitlement and no change to their sequence.
  elsif v_outcome is null then
    v_outcome := 'granted';
    insert into public.entitlements (email_lower, product, source, claim_token, preorder_id, granted_at, user_id)
      values (v_email, 'companion_guide', case when p_path = 'book' then 'book_claim' else 'share_invite' end,
              gen_random_uuid(), null, now(), null)
      returning id, claim_token into v_ent_id, v_token;

    v_enroll := coalesce(p_wants_emails, false) and v_optin_allowed;
    if v_enroll then
      perform public.enroll_guide_sequence(v_ent_id);
      update public.guide_sequence_state
        set cohort = case when p_path = 'book' then 'book_claim' else 'share_invite' end,
            buyer_name = v_name,
            is_test = v_is_test
        where entitlement_id = v_ent_id;
      if v_is_test then
        update public.guide_email_queue set is_test = true where entitlement_id = v_ent_id;
      end if;
    else
      -- No opt-in: write a STOPPED sequence state with no queue rows. guide-sequence's hourly
      -- backfill enrolls any active entitlement that has no state row, so this row is what
      -- keeps people who did not tick the box from being auto-enrolled.
      insert into public.guide_sequence_state (entitlement_id, email_lower, is_test, stopped_at, stop_reason, buyer_name, cohort)
        values (v_ent_id, v_email, v_is_test, now(), 'no_optin', v_name,
                case when p_path = 'book' then 'book_claim' else 'share_invite' end)
        on conflict (entitlement_id) do nothing;
    end if;
  end if;

  insert into public.guide_share_claims (path, link_id, email_lower, entitlement_id, outcome, reject_reason,
      where_got_it, order_no, wants_emails, enrolled, ip_hash, is_test)
    values (p_path, v_link_id, nullif(v_email, ''), v_ent_id, v_outcome, v_reason,
      nullif(p_where, ''), nullif(p_order_no, ''), coalesce(p_wants_emails, false), v_enroll, p_ip_hash, v_is_test)
    returning id into v_claim_id;

  return jsonb_build_object(
    'outcome', v_outcome,
    'claim_id', v_claim_id,
    'entitlement_id', case when v_outcome in ('granted','resent') then v_ent_id end,
    'claim_token', case when v_outcome in ('granted','resent') then v_token end,
    'enrolled', v_enroll,
    'is_test', v_is_test
  );
end;
$function$;

revoke all on function public.guide_share_peek(text, text) from public, anon, authenticated;
revoke all on function public.guide_share_request(text, text, text, text, text, text, boolean, text, text) from public, anon, authenticated;
grant execute on function public.guide_share_peek(text, text) to service_role;
grant execute on function public.guide_share_request(text, text, text, text, text, text, boolean, text, text) to service_role;
