// guide-share emails. Copy is word for word from
// marriage-ministry/companion-guide/share-paths/email-A-book-claim.txt and email-B-invite.txt.
// Styling copies guide-backfill/gift-email.ts (same colors, Georgia, button, footer).
// No em or en dashes anywhere in this file's copy.

export type Kind = "book" | "invite";

const esc = (v: string) =>
  String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const P = (s: string) => `<p style="margin:0 0 16px;">${s}</p>`;

const DESC =
  "It walks the two of you through the book one week at a time, with SCIP, L.U.V., the Stop-Loss, the Anti-Fight Plan, the Safety Plan and the Validation Exercise all in one place. It's made to write in. Type your answers, check the boxes, and sign your Commitment to Peace together. Everything saves as you go, and when you're ready you can download a PDF with all your answers filled in.";
const AFTER =
  "This link is just for you, so please don't forward it. The first time you open it, you'll be asked to create a password. After that, you can sign in on your phone or computer and pick up right where you left off.";
const OPTIN =
  "You asked for our weekly reminder emails, so one will arrive each week for 12 weeks. You can unsubscribe from them at any time.";
const CLOSE = "Take it one week at a time. We're praying for you both.";

const COPY = {
  book: {
    subject: "Your Companion Guide is ready",
    preheader: "Here is your private link.",
    intro: [
      "Thank you for reading Never Fight or Argue Again. We're so glad it's in your hands.",
      "Here is your free 12-week Companion Guide. " + DESC,
    ],
    extra: [] as string[],
    footer:
      "You're getting this because this email address was entered at neverfightorargue.com/get-the-guide/. If that wasn't you, you can ignore this email.",
  },
  invite: {
    subject: "A gift for you, from Larry & Ro",
    preheader: "Someone who cares about you wanted you to have this.",
    intro: [
      "Someone who cares about you sent you our way, and we're glad they did.",
      "We would like you to have our free 12-week Companion Guide for Never Fight or Argue Again. " + DESC,
    ],
    extra: ["If you'd like a copy of the book to go with it, you can find it at neverfightorargue.com/book/. There's no pressure at all."],
    footer:
      "You're getting this because this email address was entered on a Companion Guide invite page at neverfightorargue.com. If that wasn't you, you can ignore this email.",
  },
};
// The footer's last sentence, "Nothing else will be sent.", is only true when the person
// did NOT ask for the weekly emails, so it is dropped when they did.
const NOTHING_ELSE = "Nothing else will be sent.";

export const SUBJECTS = { book: COPY.book.subject, invite: COPY.invite.subject };

export function shareEmail(o: {
  kind: Kind;
  firstName: string;
  guideUrl: string;
  siteUrl: string;
  enrolled: boolean;
  testPrefix?: string;
}): { subject: string; html: string; text: string } {
  const c = COPY[o.kind];
  const first = (o.firstName || "").trim();
  const hi = first ? `Hi ${first},` : "Hi,";
  const site = o.siteUrl.replace(/\/$/, "");
  const members = `${site}/members/`;
  const membersShort = members.replace(/^https?:\/\//, "");
  const a = (href: string, t: string) => `<a href="${esc(href)}" style="color:#8A6330;">${esc(t)}</a>`;
  const footer = o.enrolled ? c.footer : `${c.footer} ${NOTHING_ELSE}`;
  const subject = `${o.testPrefix ?? ""}${c.subject}`;
  const linkify = (s: string) =>
    esc(s).replace("neverfightorargue.com/book/", a(`${site}/book/`, "neverfightorargue.com/book/"));

  const html = `<div style="display:none;max-height:0;overflow:hidden;">${esc(c.preheader)}</div>
<div style="background:#F7F3EA;padding:32px 16px;font-family:Georgia,'Times New Roman',serif;color:#16261C;">
  <div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #E4DCCB;padding:32px;">
    <p style="margin:0 0 22px;font-size:12px;letter-spacing:.18em;text-transform:uppercase;color:#8A6330;">Never Fight or Argue Again</p>
    <div style="font-size:16px;line-height:1.6;">
      ${P(esc(hi))}
      ${c.intro.map((s) => P(esc(s))).join("\n      ")}
      <p style="margin:0 0 16px;"><a href="${esc(o.guideUrl)}" style="display:inline-block;background:#0D2D1D;color:#F8F4E9;padding:10px 18px;text-decoration:none;font-family:Arial,sans-serif;font-weight:bold;">Open my Companion Guide</a></p>
      ${P(esc(AFTER))}
      ${o.enrolled ? P(esc(OPTIN)) : ""}
      ${P(`Sign in: ${a(members, membersShort)}<br>Forgot your password? ${a(members, "Reset it at " + membersShort)}`)}
      ${c.extra.map((s) => P(linkify(s))).join("\n      ")}
      ${P(esc(CLOSE))}
      <p style="margin:0;">With love,<br>Larry &amp; Ro</p>
    </div>
  </div>
  <p style="max-width:560px;margin:16px auto 0;font-family:Arial,sans-serif;font-size:12px;line-height:1.5;color:#5C6B60;text-align:center;">${esc(footer)}<br>Questions? ${a("mailto:hello@neverfightorargue.com", "hello@neverfightorargue.com")}</p>
</div>`;

  const lines: string[] = [hi, "", ...c.intro.flatMap((s) => [s, ""]), `Open my Companion Guide: ${o.guideUrl}`, "", AFTER, ""];
  if (o.enrolled) lines.push(OPTIN, "");
  lines.push(`Sign in: ${members}`, `Forgot your password? ${members}`, "");
  for (const s of c.extra) lines.push(s, "");
  lines.push(CLOSE, "", "With love,", "Larry & Ro", "", "---", footer, "Questions? hello@neverfightorargue.com", "");
  return { subject, html, text: lines.join("\n") };
}
