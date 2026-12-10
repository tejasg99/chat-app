import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MessageBubble } from "./MessageBubble";
import { ReadMark } from "./ReadMark";
import { useAuthStore } from "@/stores/authStore";
import { me, makeMessage } from "@/test/fixtures/messages";
import { shortAge } from "@/lib/dates";

beforeEach(() => {
  useAuthStore.setState({ user: me, status: "authenticated" });
});

describe("shortAge (chat list times)", () => {
  const now = new Date("2026-12-10T12:00:00");
  it.each([
    ["2026-12-10T11:59:40", "now"],
    ["2026-12-10T11:55:00", "5m"],
    ["2026-12-10T09:00:00", "3h"],
    ["2026-12-08T12:00:00", "2d"],
    ["2026-11-03T12:00:00", "Nov 3"],
    ["2025-11-03T12:00:00", "Nov 3, 2025"],
  ])("%s → %s", (iso, expected) => {
    expect(shortAge(new Date(iso), now)).toBe(expected);
  });
});

describe("ReadMark", () => {
  it.each(["sent", "delivered", "seen"] as const)("labels %s", (status) => {
    render(<ReadMark status={status} />);
    expect(screen.getByRole("img", { name: status[0].toUpperCase() + status.slice(1) })).toBeInTheDocument();
  });
});

describe("MessageBubble (redesign)", () => {
  const base = { chatId: "c-1", onReply: vi.fn(), onReact: vi.fn() };

  it("marks your own reactions as pressed", () => {
    render(
      <MessageBubble
        {...base}
        isGrouped={false}
        message={makeMessage({
          reactions: [
            { emoji: "👍", reactedBy: [me._id] },
            { emoji: "😂", reactedBy: ["someone-else"] },
          ],
        })}
      />,
    );
    expect(screen.getByRole("button", { name: /👍 1, including you/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "😂 1" })).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps the time for the last bubble of a run", () => {
    const message = makeMessage({ content: "first", createdAt: "2026-01-01T10:00:00.000Z" });
    const { rerender, container } = render(
      <MessageBubble {...base} isGrouped={false} groupedWithNext message={message} />,
    );
    expect(container.querySelector("time")).toBeNull();
    rerender(<MessageBubble {...base} isGrouped={false} groupedWithNext={false} message={message} />);
    expect(container.querySelector("time")).not.toBeNull();
  });

  it("hides names and avatars in direct chats", () => {
    render(<MessageBubble {...base} isGrouped={false} showSender={false} message={makeMessage()} />);
    expect(screen.queryByText("Grace Hopper")).not.toBeInTheDocument();
  });

  it("makes the message focusable so the actions menu is reachable by keyboard", () => {
    render(<MessageBubble {...base} isGrouped={false} message={makeMessage({ content: "hi" })} />);
    expect(screen.getByLabelText("Message from Grace Hopper")).toHaveAttribute("tabindex", "0");
  });
});
