import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MessageBubble } from "./MessageBubble";
import { useAuthStore } from "@/stores/authStore";
import { me, grace, makeMessage } from "@/test/fixtures/messages";
import type { IMessage } from "@/types";

const renderBubble = (message: IMessage) =>
  render(
    <MessageBubble
      message={message}
      chatId="c-1"
      isGrouped={false}
      onReply={vi.fn()}
      onReact={vi.fn()}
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
    renderBubble(makeMessage({ type: "system", content: "Ada joined the group" }));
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

    const open = screen.getByRole("button", { name: "Open image from Grace Hopper" });
    // 1200x800 scaled to fit 280 wide
    expect(open).toHaveStyle({ width: "280px", height: "187px" });
    expect(within(open).getByRole("img")).toHaveAttribute("width", "1200");

    await userEvent.click(open);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("renders older images without a stored size in a fixed box", () => {
    renderBubble(
      makeMessage({ type: "image", content: "https://res.cloudinary.com/demo/old.png" }),
    );
    expect(
      screen.getByRole("button", { name: "Open image from Grace Hopper" }),
    ).toHaveStyle({ width: "240px", height: "240px" });
  });

  it("does not show the sender name on your own messages", () => {
    renderBubble(makeMessage({ sender: { ...grace, _id: me._id, name: me.name } }));
    expect(screen.queryByText(me.name)).not.toBeInTheDocument();
  });
});
