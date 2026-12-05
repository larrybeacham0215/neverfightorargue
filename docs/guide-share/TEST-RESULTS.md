# guide-share test results, Dec 5, 2026 (11:37 to 11:45 AM ET)

Run live against NFOAA in test mode (only the tester's own inbox addresses accepted).
Real email went only to the tester's own inbox (plus-addressed). All test claims,
entitlements, links and queue rows were deleted afterward and the switches were
put back to OFF.

| # | Case | Result |
|---|---|---|
| 1 | Everything off: peek and POST on both paths | PASS. `usable:false`, "unavailable", no rows |
| 2 | Ro's link while paused; wrong code; Path 1 while closed | PASS. "unavailable", nothing granted |
| 3 | New email, Path 2, box unticked | PASS. `granted`, source `share_invite`, 1 email, stopped state `no_optin`, 0 queue rows |
| 4 | Same email again within the hour | PASS. `cooldown`, same body, no email |
| 5 | Existing holder (ticked the box) | PASS. `resent`, same claim token as before (checked the emailed link), no new row, not re-enrolled |
| 6 | Revoked entitlement | PASS. `blocked_revoked`, no email, same body |
| 6b | Refunded book order (run inside a rolled back transaction) | PASS. `blocked_revoked` |
| 7 | Path 1, box ticked, opt-in allowed | PASS. `granted`, source `book_claim`, 13 queue rows, cohort `book_claim`, email has the weekly paragraph and drops "Nothing else will be sent." |
| 8 | Path 1, box ticked, opt-in switched off | PASS. not enrolled, 0 queue rows, box hidden by peek |
| 9 | Path 2, box ticked, link allows it | PASS. 13 queue rows, cohort `share_invite` |
| 10 | Link cap 1, two requests at the same moment | PASS. exactly one granted, other `capped`; third `capped`; existing holder on a capped link also gets "unavailable" |
| 11 | Honeypot, under 2 seconds, placeholder email | PASS. `rejected`, same success body, no email |
| 12 | Bad email, name over 80, body over 4 KB, bad "where", bad order number | PASS. 400 / 400 / 413 / 400 / 400 |
| 13 | Device rate limit (5 per 10 min) | PASS. "slow_down" |
| 14 | Peek rate limit (30 per minute) | PASS. 31st peek 429 |
| 15 | Daily cap reached | PASS. "busy" for new, existing and revoked alike (fixed an order bug found here, see below) |
| 16 | Shared mail budget reached (`guide_mail_sent_today()`) | PASS. "busy" |
| 17 | Counter | PASS. `guide_mail_sent_today()` went 0 to 9 for 9 real sends; 9 emails in the inbox |
| 18 | Emailed token opens the guide | PASS. `guide?t=` returned ok, `can_set_password:true`; random token rejected |
| 19 | Test mode, address not on the list | PASS. `rejected`, success body, no email |
| 20 | Browser: both pages at phone width | PASS. box visible and unticked, success screen, closed message, client email check |
| 21 | Rendered emails vs approved copy files (8 variants) | PASS. `deno test` exact text match |
| 22 | Dash check (U+2013, U+2014) on pages, function, emails, SQL, docs, copy files | PASS. none |

Bug found and fixed during testing: the daily cap was first checked after the
per-email checks, so at the cap a revoked or cooling-down email saw the success
screen while a new email saw "busy". That difference leaked status. The cap
(and the per-link cap) now run before any per-email check.

Not exercised: actually creating a password on the guide (unchanged existing flow,
would create an Auth user); Ro using her own link (her link stays paused until Larry's go).
