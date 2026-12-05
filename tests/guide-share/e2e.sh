#!/usr/bin/env bash
# Live end to end checks for guide-share. Sends real email ONLY to the test inbox below.
#
# Before running, in the NFOAA SQL editor:
#   update guide_share_settings set share_mode='test', book_claim_on=true,
#     test_emails=array['<TEST_LOCAL>+gs*@<TEST_DOMAIN>'], ip_per_10min=200, ip_per_day=500;
#   insert into guide_share_links (code,label,status,enroll_sequence) values ('<TEST_CODE>','test','active',true);
#   -- plus one active and one revoked entitlement for +gsexist and +gsrevoked (with a stopped guide_sequence_state row each)
# After running: stop any pending guide_email_queue rows for the test addresses, delete the test
# claims, entitlements and link, and put the settings back (share_mode='off', defaults). See README.
set -u
API=${API:-https://zojsascliwlqgxcrqqlo.supabase.co/functions/v1/guide-share}
CODE=${TEST_CODE:?set TEST_CODE}
INBOX_LOCAL=${TEST_LOCAL:?set TEST_LOCAL}; INBOX_DOMAIN=${TEST_DOMAIN:?set TEST_DOMAIN}
PAUSED=${PAUSED_CODE:-}
e(){ echo "${INBOX_LOCAL}+$1@${INBOX_DOMAIN}"; }
post(){ curl -s -o /tmp/gs_body -w '%{http_code}' -X POST "$API" -H 'content-type: application/json' --data "$1"; echo " $(cat /tmp/gs_body)"; }
peek(){ curl -s -w ' %{http_code}' "$API?$1"; echo; }
inv(){ post "{\"path\":\"invite\",\"code\":\"$CODE\",\"email\":\"$1\",\"hp\":\"${3:-}\",\"ts\":${4:-5000},\"wants_emails\":${2:-false}}"; }
[ -n "$PAUSED" ] && { echo "paused link peek / post:"; peek "c=$PAUSED"; post "{\"path\":\"invite\",\"code\":\"$PAUSED\",\"email\":\"$(e gs0)\",\"hp\":\"\",\"ts\":5000}"; }
echo "test link peek:";            peek "c=$CODE"
echo "new, unticked (granted):";   inv "$(e gsnew1)"
echo "same again (cooldown):";     inv "$(e gsnew1)"
echo "existing holder (resent):";  inv "$(e gsexist)" true
echo "revoked (blocked):";         inv "$(e gsrevoked)"
echo "new, ticked (enrolled):";    inv "$(e gsinv2)" true
echo "honeypot (rejected):";       inv "$(e gsbot1)" false "http://spam"
echo "too fast (rejected):";       inv "$(e gsbot2)" false "" 300
echo "bad email (400):";           post "{\"path\":\"invite\",\"code\":\"$CODE\",\"email\":\"nope\",\"hp\":\"\",\"ts\":5000}"
echo "book, ticked:";              post "{\"path\":\"book\",\"email\":\"$(e gsbook1)\",\"where_got_it\":\"amazon\",\"hp\":\"\",\"ts\":5000,\"wants_emails\":true}"
echo "oversize (413):";            post "{\"path\":\"book\",\"email\":\"$(e gsx)\",\"pad\":\"$(head -c 5000 /dev/zero | tr '\0' a)\"}"
echo "Now check guide_share_claims outcomes, guide_email_queue counts and the test inbox."
