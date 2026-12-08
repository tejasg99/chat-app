import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { server } from "@/test/msw/server";
import { API } from "@/test/msw/handlers";
import { useAuthStore } from "@/stores/authStore";
import { useDraftStore } from "@/stores/draftStore";
import { me } from "@/test/fixtures/messages";
import { MessageInput } from "./MessageInput";

vi.mock("@/hooks/useTyping", () => ({
  useTyping: () => ({ onTypingInput: vi.fn(), stopTyping: vi.fn() }),
}));

const props = {
  chatId: "c-1",
  replyTo: null,
  onClearReply: vi.fn(),
  editing: null,
  onCancelEdit: vi.fn(),
  blocked: null,
};

beforeEach(() => {
  useAuthStore.setState({
    user: { ...me, blockedUsers: ["u-grace"] },
    status: "authenticated",
  });
  useDraftStore.getState().clearAll();
});

describe("MessageInput", () => {
  it("keeps what you typed as the chat's draft", async () => {
    const { unmount } = render(<MessageInput {...props} />);
    await userEvent.type(screen.getByLabelText("Message"), "unfinished");
    unmount();

    render(<MessageInput {...props} />);
    expect(screen.getByLabelText("Message")).toHaveValue("unfinished");
    render(<MessageInput {...props} chatId="c-2" />);
    expect(screen.getAllByLabelText("Message")[1]).toHaveValue("");
  });

  it("puts the message text in the box while editing", () => {
    render(
      <MessageInput
        {...props}
        editing={{
          _id: "m-1",
          chat: "c-1",
          sender: { _id: me._id, name: me.name },
          content: "first try",
          type: "text",
          reactions: [],
          isDeleted: false,
          createdAt: "2026-01-01T10:00:00.000Z",
        }}
      />,
    );
    expect(screen.getByLabelText("Edit message")).toHaveValue("first try");
    expect(
      screen.getByRole("button", { name: "Save edit" }),
    ).toBeInTheDocument();
  });

  it("replaces the composer when you blocked the other person, with a way back", async () => {
    server.use(
      http.delete(`${API}/users/block/u-grace`, () =>
        HttpResponse.json({
          success: true,
          statusCode: 200,
          message: "ok",
          data: { blockedUsers: [] },
        }),
      ),
    );
    render(
      <MessageInput
        {...props}
        blocked={{ kind: "byMe", userId: "u-grace", name: "Grace Hopper" }}
      />,
    );
    expect(screen.getByText("You blocked Grace Hopper")).toBeInTheDocument();
    expect(screen.queryByLabelText("Message")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Unblock" }));
    await waitFor(() =>
      expect(useAuthStore.getState().user?.blockedUsers).toEqual([]),
    );
  });

  it("tells you when the other person blocked you", () => {
    render(<MessageInput {...props} blocked={{ kind: "byThem" }} />);
    expect(
      screen.getByText("You can't reply to this conversation"),
    ).toBeInTheDocument();
  });
});
