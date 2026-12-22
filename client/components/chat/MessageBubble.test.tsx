import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MessageBubble } from "./MessageBubble";
import { useAuthStore } from "@/stores/authStore";
import { me, grace, makeMessage } from "@/test/fixtures/messages";
import type { IMessage } from "@/types";
import type { ComponentProps } from "react";

const renderBubble = (
  message: IMessage,
  extra: Partial<ComponentProps<typeof MessageBubble>> = {},
) =>
  render(
    <MessageBubble
      message={message}
      chatId="c-1"
      isGrouped={false}
      onReply={vi.fn()}
      onReact={vi.fn()}
      {...extra}
    />,
  );

beforeEach(() => {
  useAuthStore.setState({ user: me, status: "authenticated" });
});

describe("MessageBubble", () => {
  it("renders a text message with the sender's name", () => {
    renderBubble(makeMessage({ content: "Hello there" }));
    expect(screen.getByText("Hello there")).toBeInTheDocument();
    expect(screen.getByText("Grace Hopper")).toBeInTheDocument();
  });

  it("renders a reply banner with the replied-to sender's name (B1)", () => {
    renderBubble(
      makeMessage({
        content: "yes",
        replyTo: {
          _id: "m-parent",
          content: "lunch?",
          type: "text",
          isDeleted: false,
          sender: { _id: me._id, name: "Ada Lovelace" },
        },
      }),
    );
    expect(screen.getByText("lunch?")).toBeInTheDocument();
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
  });

  it("does not crash when the reply's sender is missing", () => {
    renderBubble(
      makeMessage({
        replyTo: {
          _id: "m-parent",
          content: "hi",
          type: "text",
          isDeleted: false,
        } as IMessage["replyTo"],
      }),
    );
    expect(screen.getByText("hi")).toBeInTheDocument();
  });

  it("shows a reply to a deleted message as deleted", () => {
    renderBubble(
      makeMessage({
        content: "what did you say?",
        replyTo: {
          _id: "m-parent",
          content: "",
          type: "text",
          isDeleted: true,
          sender: { _id: me._id, name: "Ada Lovelace" },
        },
      }),
    );
    expect(screen.getByText("Message deleted")).toBeInTheDocument();
  });

  it("renders a deleted message as a tombstone without actions", () => {
    renderBubble(makeMessage({ isDeleted: true, content: "" }));
    expect(screen.getByText("This message was deleted")).toBeInTheDocument();
    expect(screen.queryByLabelText("Reply")).not.toBeInTheDocument();
  });

  it("renders a system message as a centred notice", () => {
    renderBubble(
      makeMessage({ type: "system", content: "Ada joined the group" }),
    );
    expect(screen.getByText("Ada joined the group")).toBeInTheDocument();
    expect(screen.queryByText("Grace Hopper")).not.toBeInTheDocument();
  });

  it("renders an image at its stored size and opens it in a lightbox (B2)", async () => {
    renderBubble(
      makeMessage({
        type: "image",
        content: "https://res.cloudinary.com/demo/photo.png",
        image: { width: 1200, height: 800 },
      }),
    );

    const open = screen.getByRole("button", {
      name: "Open image from Grace Hopper",
    });
    // 1200x800 scaled to fit 280 wide
    expect(open).toHaveStyle({ width: "280px", height: "187px" });
    expect(within(open).getByRole("img")).toHaveAttribute("width", "1200");

    await userEvent.click(open);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("renders older images without a stored size in a fixed box", () => {
    renderBubble(
      makeMessage({
        type: "image",
        content: "https://res.cloudinary.com/demo/old.png",
      }),
    );
    expect(
      screen.getByRole("button", { name: "Open image from Grace Hopper" }),
    ).toHaveStyle({ width: "240px", height: "240px" });
  });

  it("does not show the sender name on your own messages", () => {
    renderBubble(
      makeMessage({ sender: { ...grace, _id: me._id, name: me.name } }),
    );
    expect(screen.queryByText(me.name)).not.toBeInTheDocument();
  });

  describe("sending state and receipts", () => {
    const own = () =>
      makeMessage({ sender: { _id: me._id, name: me.name }, content: "hey" });
    const outgoing = {
      clientId: "c_pending",
      chatId: "c-1",
      type: "text" as const,
      content: "hey",
      replyTo: null,
      createdAt: "2026-01-01T10:00:00.000Z",
    };

    it("shows a pending message as sending, without message actions", () => {
      renderBubble(own(), { outgoing: { ...outgoing, status: "sending" } });
      expect(screen.getByLabelText("Sending")).toBeInTheDocument();
      expect(screen.queryByLabelText("Reply")).not.toBeInTheDocument();
    });

    it("offers Retry on a failed message", async () => {
      renderBubble(own(), {
        outgoing: { ...outgoing, status: "failed", error: "No connection" },
      });
      expect(screen.getByText("Not sent")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    });

    it("shows sent, delivered and seen ticks", () => {
      const { rerender } = renderBubble(own(), {
        receipt: { status: "sent", seenBy: [] },
      });
      expect(screen.getByLabelText("Sent")).toBeInTheDocument();

      const props = {
        message: own(),
        chatId: "c-1",
        isGrouped: false,
        onReply: vi.fn(),
        onReact: vi.fn(),
      };
      rerender(
        <MessageBubble {...props} receipt={{ status: "seen", seenBy: [] }} />,
      );
      expect(screen.getByLabelText("Seen")).toBeInTheDocument();
    });

    it("lists who has seen a group message", async () => {
      const seenBy = [{ ...grace, isOnline: false, lastSeen: "" }];
      renderBubble(own(), {
        receipt: { status: "delivered", seenBy },
        showSeenBy: true,
      });

      await userEvent.click(screen.getByRole("button", { name: "Seen by 1" }));
      expect(await screen.findByText(grace.name)).toBeInTheDocument();
    });
  });
});

describe("MessageBubble (Milestone 4)", () => {
  beforeEach(() => {
    useAuthStore.setState({ user: me, status: "authenticated" });
  });

  it("marks edited messages", () => {
    renderBubble(
      makeMessage({
        content: "fixed typo",
        editedAt: "2026-01-01T10:05:00.000Z",
      }),
    );
    expect(screen.getByText("edited")).toBeInTheDocument();
  });

  it("words system messages for the reader", () => {
    renderBubble(
      makeMessage({
        type: "system",
        content: "Grace Hopper added Ada Lovelace",
        system: {
          event: "member_added",
          actor: { _id: grace._id, name: grace.name },
          targets: [{ _id: me._id, name: me.name }],
          value: null,
        },
      }),
    );
    expect(screen.getByText("Grace Hopper added you")).toBeInTheDocument();
  });

  it("offers no way to react in a blocked chat, but still shows reactions (S20)", async () => {
    renderBubble(
      makeMessage({ reactions: [{ emoji: "👍", reactedBy: [grace._id] }] }),
      {
        onReact: undefined,
      },
    );
    expect(
      screen.queryByRole("button", { name: "Add reaction" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "👍 1" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reply" })).toBeInTheDocument();
  });
});

describe("MessageBubble (Milestone 14)", () => {
  it("says when an admin removed a message", () => {
    renderBubble(
      makeMessage({ isDeleted: true, content: "", removedByAdmin: true }),
    );
    expect(screen.getByText("Removed by an admin")).toBeInTheDocument();
  });

  it("shows when a disappearing message will go", () => {
    renderBubble(makeMessage({ expiresAt: "2099-01-01T00:00:00.000Z" }));
    expect(screen.getByLabelText(/disappears/i)).toBeInTheDocument();
  });

  it("acts as a checkbox in selection mode", async () => {
    const onToggle = vi.fn();
    const message = makeMessage();
    renderBubble(message, { selection: { selected: true, onToggle } });
    const box = screen.getByRole("checkbox");
    expect(box).toBeChecked();
    await userEvent.click(box);
    expect(onToggle).toHaveBeenCalled();
  });
});
