import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DeleteMessagesDialog } from "./DeleteMessagesDialog";
import { useAuthStore } from "@/stores/authStore";
import { makeChat, makeMessage, me } from "@/test/fixtures/messages";

const deleteMessages = vi.fn();
vi.mock("@/lib/deleting", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/deleting")>()),
  deleteMessages: (...args: unknown[]) => deleteMessages(...args),
}));

const mine = makeMessage({
  _id: "m-mine",
  sender: { _id: me._id, name: me.name },
});
const theirs = makeMessage({ _id: "m-theirs" });

beforeEach(() => {
  deleteMessages.mockReset().mockResolvedValue(undefined);
  useAuthStore.setState({ user: me, status: "authenticated" });
});

describe("DeleteMessagesDialog (M14)", () => {
  it("offers both choices for your own message and says screenshots can't be undone", async () => {
    const onOpenChange = vi.fn();
    render(
      <DeleteMessagesDialog
        chat={makeChat()}
        messages={[mine]}
        onOpenChange={onOpenChange}
      />,
    );

    expect(screen.getByText(/screenshot/i)).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Delete for everyone" }),
    );
    expect(deleteMessages).toHaveBeenCalledWith("c-1", [mine], "everyone");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("only offers delete for me when someone else's message is picked", async () => {
    render(
      <DeleteMessagesDialog
        chat={makeChat()}
        messages={[mine, theirs]}
        onOpenChange={vi.fn()}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Delete for everyone" }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Delete for me" }),
    );
    expect(deleteMessages).toHaveBeenCalledWith("c-1", [mine, theirs], "me");
  });

  it("tells a group admin the message will say it was removed by an admin", () => {
    render(
      <DeleteMessagesDialog
        chat={makeChat({ type: "group", admins: [me._id] })}
        messages={[theirs]}
        onOpenChange={vi.fn()}
      />,
    );
    expect(screen.getByText(/Removed by an admin/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Delete for everyone" }),
    ).toBeInTheDocument();
  });
});
