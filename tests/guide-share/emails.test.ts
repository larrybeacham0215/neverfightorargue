// deno test tests/guide-share/emails.test.ts --allow-read
// Checks the rendered emails against the approved copy files and for dashes.
import { shareEmail } from "../../supabase/functions/guide-share/emails.ts";

const COPY_DIR = Deno.env.get("SHARE_COPY_DIR") ?? "../marriage-ministry/companion-guide/share-paths";
const DASH = /[\u2013\u2014]/;

function expectedText(file: string, name: string, enrolled: boolean, token: string): string {
  const raw = Deno.readTextFileSync(`${COPY_DIR}/${file}`);
  const body = raw.split("\n").slice(3).join("\n"); // drop Subject, Preview, blank
  let t = body.replace("[FIRST_NAME]", name).replace("[THEIR_PRIVATE_TOKEN]", token);
  if (!name) t = t.replace("Hi ,", "Hi,");
  t = enrolled ? t.replace("[ONLY IF THEY TICKED THE BOX] ", "") : t.replace(/\[ONLY IF THEY TICKED THE BOX\][^\n]*\n\n/, "");
  if (enrolled) t = t.replace(" Nothing else will be sent.", "");
  return t.trim();
}

for (const [kind, file] of [["book", "email-A-book-claim.txt"], ["invite", "email-B-invite.txt"]] as const) {
  for (const name of ["Sarah", ""]) {
    for (const enrolled of [false, true]) {
      Deno.test(`${kind} name=${name || "none"} enrolled=${enrolled}`, () => {
        const token = "00000000-0000-4000-8000-000000000001";
        const e = shareEmail({ kind, firstName: name, guideUrl: `https://neverfightorargue.com/guide/?t=${token}`, siteUrl: "https://neverfightorargue.com", enrolled });
        const want = expectedText(file, name, enrolled, token);
        if (e.text.trim() !== want) {
          throw new Error(`text mismatch\n--- got\n${e.text}\n--- want\n${want}`);
        }
        const raw = Deno.readTextFileSync(`${COPY_DIR}/${file}`);
        const subj = raw.split("\n")[0].replace("Subject: ", "");
        if (e.subject !== subj) throw new Error(`subject ${e.subject} != ${subj}`);
        if (DASH.test(e.subject + e.html + e.text)) throw new Error("dash found");
        if (e.html.includes("weekly reminder emails") !== enrolled) throw new Error("opt-in paragraph wrong");
        if (!e.html.includes(name ? `Hi ${name},` : ">Hi,<")) throw new Error("greeting wrong");
      });
    }
  }
}
