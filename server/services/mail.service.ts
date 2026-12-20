import { env } from "../config/env.ts";
import { logger } from "../utils/logger.ts";

/**
 * Outgoing email (verification, password reset, sign-in alerts). Callers build a
 * message and call sendMail; the driver (MAIL_DRIVER) decides where it goes:
 *
 *   - "mailjet": Mailjet's Send API v3.1, authenticated with the API key and secret.
 *   - "console": logs the message and keeps the last few in memory (sentMail), so
 *     local runs, integration tests and E2E can read the links without a real inbox.
 */
export interface MailMessage {
  to: string;
  toName?: string;
  subject: string;
  text: string;
  html: string;
}

const MAILJET_SEND_URL = "https://api.mailjet.com/v3.1/send";
const SEND_TIMEOUT_MS = 10_000;
const OUTBOX_SIZE = 50;

const outbox: MailMessage[] = [];

/** Messages the console driver has "sent", oldest first. For tests and E2E only. */
export const sentMail = (): readonly MailMessage[] => outbox;

/** The newest console-driver message to this address (whose subject contains `subject`), if any */
export const lastMailTo = (address: string, subject = ""): MailMessage | undefined =>
  [...outbox]
    .reverse()
    .find(
      (m) =>
        m.to.toLowerCase() === address.toLowerCase() &&
        m.subject.toLowerCase().includes(subject.toLowerCase()),
    );

export const clearSentMail = (): void => {
  outbox.length = 0;
};

interface MailjetResult {
  Messages?: { Status?: string; Errors?: { ErrorMessage?: string; ErrorCode?: string }[] }[];
  ErrorMessage?: string;
}

const sendWithMailjet = async (message: MailMessage): Promise<void> => {
  const auth = Buffer.from(`${env.mailjetApiKey}:${env.mailjetApiSecret}`).toString("base64");
  const res = await fetch(MAILJET_SEND_URL, {
    method: "POST",
    headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      SandboxMode: env.mailjetSandbox,
      Messages: [
        {
          From: { Email: env.mailFromEmail, Name: env.mailFromName },
          To: [{ Email: message.to, ...(message.toName ? { Name: message.toName } : {}) }],
          Subject: message.subject,
          TextPart: message.text,
          HTMLPart: message.html,
        },
      ],
    }),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });

  const body = (await res.json().catch(() => ({}))) as MailjetResult;
  const result = body.Messages?.[0];
  if (res.ok && result?.Status === "success") return;

  // Never log the recipient: an address is personal data
  const reason =
    result?.Errors?.map((e) => `${e.ErrorCode}: ${e.ErrorMessage}`).join("; ") ||
    body.ErrorMessage ||
    `HTTP ${res.status}`;
  throw new Error(`Mailjet refused the message (${reason})`);
};

const sendToConsole = (message: MailMessage): void => {
  outbox.push(message);
  if (outbox.length > OUTBOX_SIZE) outbox.shift();
  logger.info(
    { to: message.to, subject: message.subject, text: message.text },
    "Email (console driver, not sent)",
  );
};

/** Sends one message. Throws if the provider refuses it or doesn't answer in time. */
export const sendMail = async (message: MailMessage): Promise<void> => {
  if (env.mailDriver === "mailjet") return sendWithMailjet(message);
  sendToConsole(message);
};
