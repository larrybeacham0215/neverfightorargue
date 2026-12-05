# Companion Guide share paths (guide-share)

Two public front doors into the same live Companion Guide. Both end at the
existing `/guide/?t=<claim_token>` first visit (create a password), then
`/members/` sign in. The guide page, the `guide` function, `guide-backfill` and
`guide-sequence` are not changed.

| Path | Page in this repo | Live URL once merged |
|---|---|---|
| 1. "I already have the book" | `get-the-guide/index.html` | `https://neverfightorargue.com/get-the-guide/` |
| 2. Ro or Larry's invite link | `guide/invite/index.html` | `https://neverfightorargue.com/guide/invite/?c=<code>` |

Both pages are `noindex,nofollow`, send no referrer and are not in `sitemap.xml`.

## What a visitor sees

1. They type a first name (optional) and their own email. Path 1 also asks
   "Where did you get your book?" (optional). Both pages show one unticked box:
   "Also send me the weekly reminder emails (one a week for 12 weeks)."
2. They always see the same "Your guide is on its way" screen, whatever
   happened behind the scenes, so nobody can use the page to find out who has
   the guide.
3. We email THAT address its own private guide link. Only the owner of the
   inbox can open it.

Only three answers look different, and none of them says anything about an email:
- Path or link closed: "This link isn't taking new requests right now. Please write hello@neverfightorargue.com and we'll send you a copy." (Path 1 says "This page" instead of "This link".)
- Daily cap reached: "We're getting a lot of requests today. Please try again tomorrow."
- Too many requests from one device: "Too many requests from this device. Please wait a few minutes and try again."

## What happens behind the scenes

Everything runs in one database function, `guide_share_request`, inside one
transaction (one request at a time, so caps cannot be beaten by two clicks at once).
Checks run in this order:

1. Switches (see below). Closed: nothing is written, "closed" message.
2. Per device: 5 requests per 10 minutes, 20 per day (device = salted hash of the IP; the raw IP is never stored).
3. Spam trap field filled, form sent in under 2 seconds, or a placeholder address
   (example.com, test@ and similar): logged as `rejected`, same success screen, no email.
4. Per link cap, if a link has one (Ro's link has none).
5. Daily cap: 40 guide-share emails per New York day, and the shared guide mail
   budget of 100 per day counted by `guide_mail_sent_today()` (same budget as the
   weekly emails and the past buyer gift, under Brevo's 300 per day shared with KDM).
6. Per email: 1 email per hour, 3 per day. Extra requests are `cooldown`, success screen, no email.
7. Then the email address itself:
   - Already has the guide: we send the SAME private link again (`resent`). No new row. Their weekly emails are not touched.
   - Has a revoked guide, or their book order was refunded: nothing is granted or sent (`blocked_revoked`), success screen.
   - New: we create a normal `companion_guide` entitlement (`source` = `book_claim` or `share_invite`), with a fresh claim token, no preorder, no pickup QR.
8. Weekly emails: only if the person ticked the box AND the path allows it
   (`guide_share_settings.book_enroll_optin` for Path 1, `guide_share_links.enroll_sequence` for a link).
   If they did not tick it, we write a STOPPED `guide_sequence_state` row
   (`stop_reason = 'no_optin'`) with no queue rows. This matters: `guide-sequence`
   enrolls every active guide holder that has no state row on its hourly run, so
   this row is what keeps people who did not tick the box from being auto-enrolled.
9. The Edge Function `guide-share` sends Email A (Path 1) or Email B (Path 2)
   through Brevo from hello@neverfightorargue.com, and stamps `email_sent_at`.
   If Brevo fails the row becomes `failed`; the person can simply ask again.

Every attempt is a row in `guide_share_claims` with its `outcome`.

## Switches (all OFF as shipped)

Switches are rows in the database, not Edge Function secrets, so each one is a
single SQL line in the Supabase SQL editor for project NFOAA and works on the next request.

```sql
-- See everything
select * from guide_share_settings;
select code, label, status, max_claims, expires_at, enroll_sequence from guide_share_links;

-- Master switch for both paths: 'off' | 'test' | 'on'
update guide_share_settings set share_mode = 'on';

-- Ro's link (Path 2): 'active' | 'paused' | 'revoked'
update guide_share_links set status = 'active' where label = 'ro';
update guide_share_links set status = 'paused' where label = 'ro';

-- Path 1 book page
update guide_share_settings set book_claim_on = true;
```

Pausing never removes the guide from anyone who already has it.

Optional extra kill switch: set Edge Function secret `GUIDE_SHARE_ON=0` to stop
both paths no matter what the table says.

Other settings in `guide_share_settings`: `daily_cap` (40), `mail_budget` (100),
`email_per_hour` (1), `email_per_day` (3), `ip_per_10min` (5), `ip_per_day` (20),
`book_order_no` ('off' | 'optional' | 'required', shows an Amazon order number
field, format check only, never verified with Amazon), `test_emails` (used only in test mode).

### Test mode

`share_mode = 'test'` accepts only addresses listed in `test_emails` (a `*` is a
wildcard, for example `someone+gs*@example.org`). Anyone else gets the normal
success screen and nothing happens (`rejected`, `test_mode_not_allowlisted`).
Test emails carry a `[TEST] ` subject prefix.

## Making a new invite link

```sql
insert into guide_share_links (code, label, status, max_claims, enroll_sequence, note)
values ('<label>-<10 random chars from a-z and 2-9 without l,o,i,0,1>', '<label>', 'paused', null, true, '<who it is for>');
```

The link is `https://neverfightorargue.com/guide/invite/?c=<code>`. Treat codes
as private; this repo is public, so do not commit real codes.

## Reports

```sql
-- How many people came through each door
select source, count(*) from entitlements where source in ('book_claim','share_invite') group by 1;
-- What happened to requests today
select path, outcome, count(*) from guide_share_claims
where created_at >= date_trunc('day', now() at time zone 'America/New_York') at time zone 'America/New_York'
group by 1, 2 order by 1, 2;
-- Where Path 1 readers got the book
select where_got_it, count(*) from guide_share_claims where path = 'book' and outcome = 'granted' group by 1;
```

## Files

- `supabase/sql/2026-12-05-guide-share.sql`: tables, switches, `guide_share_peek`, `guide_share_request`, and the updated `guide_mail_sent_today()`. Additive and safe to re-run.
- `supabase/functions/guide-share/index.ts`: the Edge Function (deploy with `--no-verify-jwt`).
- `supabase/functions/guide-share/emails.ts`: Email A and Email B, word for word from the approved copy.
- `tests/guide-share/emails.test.ts`: checks the rendered emails against the approved copy files and for dashes. Run: `SHARE_COPY_DIR=<folder with email-A-book-claim.txt> deno test --allow-read --allow-env tests/guide-share/emails.test.ts`
- `tests/guide-share/e2e.sh`: the live end to end checks (needs test mode, see the script header).

## Known edges

- Someone who claims without ticking the box and later buys the book will keep the stopped state row, so the weekly emails will not start for them automatically. Fix by hand if it ever matters: `select enroll_guide_sequence(id)` after clearing their `guide_sequence_state.stopped_at`.
- An existing holder who ticks the box gets their link again but is not newly enrolled (per spec: no second enrollment).
- Brevo click tracking wraps the links in the emails, same as the other guide emails.
