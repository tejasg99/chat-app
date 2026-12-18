/* eslint-disable no-console -- a CLI script that reports to the terminal */
/**
 * Sends one test email with the current mail settings, to check a Mailjet setup.
 *
 *   npm run mail:test -- you@example.com
 *
 * With MAIL_DRIVER=console it only logs the message. Add MAILJET_SANDBOX=true to
 * have Mailjet check the key, secret and sender without delivering anything.
 */
import { env } from "../config/env.ts";
import { sendMail } from "../services/mail.service.ts";

const to = process.argv[2];
if (!to || !to.includes("@")) {
  console.error("Usage: npm run mail:test -- you@example.com");
  process.exit(1);
}

try {
  await sendMail({
    to,
    subject: "Chat2Vent test email",
    text: "If you can read this, email sending works.",
    html: "<p>If you can read this, email sending works.</p>",
  });
  const how =
    env.mailDriver === "console"
      ? "logged (MAIL_DRIVER=console, nothing was sent)"
      : env.mailjetSandbox
        ? "accepted by Mailjet in sandbox mode (not delivered)"
        : "sent through Mailjet";
  console.log(`Test email ${how}, from ${env.mailFromEmail}.`);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
