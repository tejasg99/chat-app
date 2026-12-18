import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../../config/env.ts";
import { clearSentMail, lastMailTo, sendMail, sentMail } from "../../services/mail.service.ts";

const message = {
  to: "ada@example.com",
  toName: "Ada",
  subject: "Verify your email",
  text: "Open https://chat.example.com/verify?token=abc",
  html: "<p>Open <a href='https://chat.example.com/verify?token=abc'>this link</a></p>",
};

// env is frozen only in its type: tests switch the driver per case
const settings = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };
const original = { ...env };

afterEach(() => {
  Object.assign(settings, original);
  vi.restoreAllMocks();
  clearSentMail();
});

describe("console driver", () => {
  it("is the default in tests and keeps messages for reading back", async () => {
    expect(env.mailDriver).toBe("console");
    await sendMail(message);
    expect(sentMail()).toHaveLength(1);
    expect(lastMailTo("ADA@example.com")?.text).toContain("token=abc");
  });

  it("keeps only the newest 50", async () => {
    for (let i = 0; i < 55; i++) await sendMail({ ...message, subject: `#${i}` });
    expect(sentMail()).toHaveLength(50);
    expect(sentMail()[0].subject).toBe("#5");
  });
});

describe("mailjet driver", () => {
  beforeEach(() => {
    Object.assign(settings, {
      mailDriver: "mailjet",
      mailjetApiKey: "key",
      mailjetApiSecret: "secret",
      mailFromEmail: "no-reply@chat.example.com",
      mailFromName: "Chat2Vent",
    });
  });

  const answer = (status: number, body: unknown) =>
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status }));

  it("posts one message to the Send API with basic auth", async () => {
    const fetchMock = answer(200, { Messages: [{ Status: "success" }] });
    await sendMail(message);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.mailjet.com/v3.1/send");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from("key:secret").toString("base64")}`,
    );
    expect(JSON.parse(init.body as string)).toEqual({
      SandboxMode: false,
      Messages: [
        {
          From: { Email: "no-reply@chat.example.com", Name: "Chat2Vent" },
          To: [{ Email: "ada@example.com", Name: "Ada" }],
          Subject: message.subject,
          TextPart: message.text,
          HTMLPart: message.html,
        },
      ],
    });
    expect(sentMail()).toHaveLength(0);
  });

  it("throws with Mailjet's reason, without the recipient", async () => {
    answer(400, {
      Messages: [
        {
          Status: "error",
          Errors: [{ ErrorCode: "send-0011", ErrorMessage: "Sender not authorized" }],
        },
      ],
    });
    const error = await sendMail(message).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("Sender not authorized");
    expect((error as Error).message).not.toContain("ada@example.com");
  });

  it("throws on a bad key", async () => {
    answer(401, { ErrorMessage: "API key authentication/authorization failure" });
    await expect(sendMail(message)).rejects.toThrow(/authentication/);
  });
});
