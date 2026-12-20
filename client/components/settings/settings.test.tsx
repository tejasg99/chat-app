import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { server } from "@/test/msw/server";
import { API } from "@/test/msw/handlers";
import { useAuthStore } from "@/stores/authStore";
import { me } from "@/test/fixtures/messages";
import { BlockedUsersSection } from "./BlockedUsersSection";
import { ChangePasswordForm } from "./ChangePasswordForm";
import { ProfileSection } from "./ProfileSection";

const ok = <T,>(data: T) =>
  HttpResponse.json({ success: true, statusCode: 200, message: "ok", data });

const renderWithQuery = (ui: React.ReactElement) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {ui}
    </QueryClientProvider>,
  );

beforeEach(() => {
  useAuthStore.setState({
    user: { ...me, blockedUsers: ["u-grace"] },
    accessToken: "token",
    status: "authenticated",
  });
});

describe("BlockedUsersSection", () => {
  it("lists blocked people and unblocks them", async () => {
    let blocked = [{ _id: "u-grace", name: "Grace Hopper", avatar: "" }];
    server.use(
      http.get(`${API}/users/me/blocked`, () => ok(blocked)),
      http.delete(`${API}/users/block/u-grace`, () => {
        blocked = [];
        return ok({ blockedUsers: [] });
      }),
    );
    renderWithQuery(<BlockedUsersSection />);

    expect(await screen.findByText("Grace Hopper")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Unblock" }));

    expect(
      await screen.findByText("You haven't blocked anyone."),
    ).toBeInTheDocument();
    expect(useAuthStore.getState().user?.blockedUsers).toEqual([]);
  });
});

describe("ChangePasswordForm", () => {
  it("shows problems before sending anything", async () => {
    let called = false;
    server.use(
      http.post(`${API}/auth/change-password`, () => {
        called = true;
        return ok({ otherSessionsEnded: 0 });
      }),
    );
    render(<ChangePasswordForm />);
    await userEvent.type(screen.getByLabelText("New password"), "abc");
    await userEvent.click(
      screen.getByRole("button", { name: "Change password" }),
    );

    expect(screen.getByText("Enter your current password")).toBeInTheDocument();
    expect(screen.getByText("Use at least 10 characters")).toBeInTheDocument();
    expect(called).toBe(false);
  });

  it("sends the change and clears the form", async () => {
    let body: unknown;
    server.use(
      http.post(`${API}/auth/change-password`, async ({ request }) => {
        body = await request.json();
        return ok({ otherSessionsEnded: 2 });
      }),
    );
    render(<ChangePasswordForm />);
    await userEvent.type(screen.getByLabelText("Current password"), "old-pass");
    await userEvent.type(screen.getByLabelText("New password"), "new-pass-2026");
    await userEvent.type(
      screen.getByLabelText("Confirm new password"),
      "new-pass-2026",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Change password" }),
    );

    await waitFor(() =>
      expect(body).toEqual({
        currentPassword: "old-pass",
        newPassword: "new-pass-2026",
      }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Current password")).toHaveValue(""),
    );
  });
});

describe("ProfileSection", () => {
  it("saves a new name", async () => {
    server.use(
      http.patch(`${API}/users/me`, async ({ request }) => {
        const { name } = (await request.json()) as { name: string };
        return ok({ ...me, name });
      }),
    );
    render(<ProfileSection />);
    const input = screen.getByLabelText("Display name");
    await userEvent.clear(input);
    await userEvent.type(input, "Ada King");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(useAuthStore.getState().user?.name).toBe("Ada King"),
    );
  });

  it("won't save a name that's too short", async () => {
    render(<ProfileSection />);
    const input = screen.getByLabelText("Display name");
    await userEvent.clear(input);
    await userEvent.type(input, "A");
    expect(
      screen.getByText("Name must be at least 2 characters"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });
});
