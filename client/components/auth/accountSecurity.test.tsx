import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { server } from "@/test/msw/server";
import { API } from "@/test/msw/handlers";
import { useAuthStore } from "@/stores/authStore";
import { me } from "@/test/fixtures/messages";
import { SignupForm } from "./SignupForm";
import { LoginForm } from "./LoginForm";
import { TwoFactorSection } from "@/components/settings/TwoFactorSection";

// Milestone 11 screens: sign-up that signs nobody in (S25), the two-step code
// step at sign-in, and turning two-step on in Settings.

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: push, prefetch: vi.fn() }),
}));

const ok = <T,>(data: T, status = 200) =>
  HttpResponse.json({ success: true, statusCode: status, message: "ok", data }, { status });

const fail = (status: number, message: string, errors?: string[]) =>
  HttpResponse.json(
    { success: false, statusCode: status, message, data: errors ? { errors } : null },
    { status },
  );

const withQuery = (ui: React.ReactElement) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {ui}
    </QueryClientProvider>,
  );

beforeEach(() => {
  push.mockReset();
  useAuthStore.setState({ user: null, accessToken: null, status: "unauthenticated" });
});

describe("SignupForm", () => {
  it("asks for 10 characters before sending anything", async () => {
    let called = false;
    server.use(http.post(`${API}/auth/signup`, () => ((called = true), ok(null, 202))));
    render(<SignupForm />);
    await userEvent.type(screen.getByLabelText("Name"), "Ada");
    await userEvent.type(screen.getByLabelText("Email"), "ada@example.com");
    await userEvent.type(screen.getByLabelText("Password", { exact: true }), "short123");
    await userEvent.type(screen.getByLabelText("Confirm password"), "short123");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("Use at least 10 characters")).toBeInTheDocument();
    expect(called).toBe(false);
  });

  it("says to check email and signs nobody in", async () => {
    server.use(http.post(`${API}/auth/signup`, () => ok(null, 202)));
    render(<SignupForm />);
    await userEvent.type(screen.getByLabelText("Name"), "Ada");
    await userEvent.type(screen.getByLabelText("Email"), "ada@example.com");
    await userEvent.type(screen.getByLabelText("Password", { exact: true }), "a-long-password");
    await userEvent.type(screen.getByLabelText("Confirm password"), "a-long-password");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(await screen.findByRole("heading", { name: "Check your email" })).toBeInTheDocument();
    expect(screen.getByText("ada@example.com")).toBeInTheDocument();
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });
});

describe("LoginForm with two-step on", () => {
  it("asks for the code after the password, then signs in", async () => {
    let verifyBody: unknown;
    server.use(
      http.post(`${API}/auth/login`, () =>
        ok({ twoFactorRequired: true, challengeToken: "challenge-token-abcdefghijklmnop" }),
      ),
      http.post(`${API}/auth/2fa/verify`, async ({ request }) => {
        verifyBody = await request.json();
        return ok({ user: me, accessToken: "access-token" });
      }),
    );
    render(<LoginForm />);
    await userEvent.type(screen.getByLabelText("Email"), "ada@example.com");
    await userEvent.type(screen.getByLabelText("Password", { exact: true }), "a-long-password");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("heading", { name: "Two-step sign-in" })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Code"), "123 456");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/chats"));
    expect(verifyBody).toEqual({ challengeToken: "challenge-token-abcdefghijklmnop", code: "123456" });
    expect(useAuthStore.getState().accessToken).toBe("access-token");
  });

  it("takes a recovery code instead, and shows a wrong one", async () => {
    server.use(
      http.post(`${API}/auth/login`, () =>
        ok({ twoFactorRequired: true, challengeToken: "challenge-token-abcdefghijklmnop" }),
      ),
      http.post(`${API}/auth/2fa/verify`, () => fail(401, "That recovery code isn't valid")),
    );
    render(<LoginForm />);
    await userEvent.type(screen.getByLabelText("Email"), "ada@example.com");
    await userEvent.type(screen.getByLabelText("Password", { exact: true }), "a-long-password");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await userEvent.click(await screen.findByRole("button", { name: /use a recovery code/i }));
    await userEvent.type(screen.getByLabelText("Recovery code"), "abcde-fghjk");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That recovery code isn't valid");
    expect(push).not.toHaveBeenCalled();
  });
});

describe("TwoFactorSection", () => {
  beforeEach(() => {
    useAuthStore.setState({ user: me, accessToken: "token", status: "authenticated" });
  });

  it("sets up with a QR code and shows the recovery codes once", async () => {
    const codes = Array.from({ length: 10 }, (_, i) => `abcd${i}-efgh${i}`);
    server.use(
      http.post(`${API}/auth/2fa/setup`, () =>
        ok({ secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/x", qrCode: "data:image/svg+xml;base64,AA" }),
      ),
      http.post(`${API}/auth/2fa/enable`, () => ok({ recoveryCodes: codes })),
      http.get(`${API}/auth/2fa`, () => ok({ enabled: true, recoveryCodesLeft: 10 })),
    );
    withQuery(<TwoFactorSection me={{ ...me, twoFactorEnabled: false, hasPassword: true }} />);

    await userEvent.click(screen.getByRole("button", { name: "Set up two-step sign-in" }));
    expect(await screen.findByAltText("QR code for your authenticator app")).toBeInTheDocument();
    expect(screen.getByLabelText("Setup key")).toHaveTextContent("JBSWY3DPEHPK3PXP");

    await userEvent.type(screen.getByLabelText("Code from the app"), "12");
    await userEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(await screen.findByText("Enter the 6-digit code")).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Code from the app"), "3456");
    await userEvent.click(screen.getByRole("button", { name: "Turn on" }));
    const list = await screen.findByRole("list", { name: "Recovery codes" });
    expect(list.querySelectorAll("li")).toHaveLength(10);
    expect(useAuthStore.getState().user?.twoFactorEnabled).toBe(true);
  });

  it("asks for the password again before turning it off", async () => {
    let disableCalls = 0;
    let confirmed = false;
    server.use(
      http.get(`${API}/auth/2fa`, () => ok({ enabled: true, recoveryCodesLeft: 9 })),
      http.post(`${API}/auth/2fa/disable`, () => {
        disableCalls += 1;
        return confirmed ? ok(null) : fail(403, "Confirm it's you first", ["reauth_required"]);
      }),
      http.post(`${API}/auth/reauth`, () => ((confirmed = true), ok(null))),
    );
    withQuery(<TwoFactorSection me={{ ...me, twoFactorEnabled: true, hasPassword: true }} />);

    expect(await screen.findByText(/9 recovery codes left/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Turn off" }));
    const dialog = await screen.findByRole("dialog", { name: "Confirm it's you" });
    await userEvent.type(screen.getByLabelText("Password", { exact: true }), "a-long-password");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(disableCalls).toBe(2));
    expect(dialog).not.toBeInTheDocument();
    expect(useAuthStore.getState().user?.twoFactorEnabled).toBe(false);
  });
});
