import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { useAuthStore } from "@/stores/authStore";
import { useEncryptionStore } from "@/stores/encryptionStore";
import type { Opened } from "@/lib/e2ee/engine";
import { grace, makeChat, makeMessage, me } from "@/test/fixtures/messages";
import type { IMessage } from "@/types";
import { EncryptionDetails } from "./EncryptionDetails";
import { KeyChangeBar } from "./EncryptionBar";
import { ChatListItem } from "./ChatListItem";
import { MessageBubble } from "./MessageBubble";

const encryption = vi.hoisted(() => vi.fn());
vi.mock("@/lib/e2ee/service", () => ({
  encryptionSupported: () => true,
  EncryptionService: class {
    call = encryption;
    poke = () => {};
    stop = async () => {};
  },
}));
const { startEncryption } = await import("@/lib/encryption");

const sealed = (extra: Partial<IMessage> = {}) =>
  makeMessage({
    type: "encrypted",
    content: "",
    clientId: "client-1",
    encrypted: { ciphertext: "x", commitment: "c", file: null },
    ...extra,
  });
const opened = (text: string, senderKnown = true): Opened => ({
  status: "open",
  content: { type: "text", text },
  proof: { payload: "p", key: "k" },
  senderKnown,
});
const wrap = (ui: React.ReactElement) =>
  render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
const bubble = (message: IMessage, extra = {}) =>
  wrap(<MessageBubble message={message} chatId="c-1" isGrouped={false} onReply={vi.fn()} {...extra} />);

// jsdom has none; the bar asks whether there's room for the details panel
vi.stubGlobal("matchMedia", () => ({
  matches: false,
  addEventListener: () => {},
  removeEventListener: () => {},
}));

beforeEach(() => {
  queryClient.clear();
  encryption.mockReset();
  useAuthStore.setState({ user: me, status: "authenticated" });
  startEncryption(me._id);
  useEncryptionStore.getState().reset();
  useEncryptionStore.setState({ status: "ready" });
});

describe("messages in an encrypted chat", () => {
  it("are opened when shown, quotes included", async () => {
    encryption.mockImplementation(async (_method, { id }) =>
      opened(id === "m-quoted" ? "the question" : "the answer"),
    );
    const onReply = vi.fn();
    const body = { ciphertext: "q", commitment: "c", clientId: "client-0" };
    bubble(
      sealed({
        replyTo: { _id: "m-quoted", content: "", type: "encrypted", isDeleted: false, encrypted: body, sender: me },
      }),
      { onReply },
    );
    expect(await screen.findByText("the answer")).toBeInTheDocument();
    expect(await screen.findByText("the question")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Reply" }));
    // Replying works on the text, not the ciphertext
    expect(onReply.mock.calls[0][0]).toMatchObject({ type: "text", content: "the answer" });
  });

  it("say so when they can't be read, and appear once the key arrives", async () => {
    encryption.mockResolvedValue({ status: "waiting" });
    bubble(sealed());
    expect(await screen.findByText("Waiting for this message's key")).toBeInTheDocument();
    await vi.waitFor(() => expect(encryption).toHaveBeenCalled());
    encryption.mockResolvedValue(opened("here it is"));
    useEncryptionStore.getState().bump();
    expect(await screen.findByText("here it is")).toBeInTheDocument();
  });

  it("mark older ones as not encrypted, and senders the keys can't prove", async () => {
    encryption.mockResolvedValue(opened("from the backup", false));
    bubble(makeMessage({ content: "from before" }), { notEncrypted: true });
    expect(screen.getByText("Not encrypted")).toBeInTheDocument();
    bubble(sealed());
    expect(await screen.findByRole("img", { name: "Sender can't be confirmed" })).toBeInTheDocument();
  });

  it("offer Edit on encrypted messages, not on readable ones from before", async () => {
    const user = userEvent.setup();
    const mine = makeMessage({ content: "from before", sender: { _id: me._id, name: me.name } });
    const { unmount } = bubble(mine, { onEdit: vi.fn(), notEncrypted: true });
    await user.click(screen.getByRole("button", { name: "More actions" }));
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Edit" })).toBeNull();
    unmount();
    bubble(mine, { onEdit: vi.fn() });
    await user.click(screen.getByRole("button", { name: "More actions" }));
    expect(await screen.findByRole("menuitem", { name: "Edit" })).toBeInTheDocument();
  });

  it("show their text in the chat list", async () => {
    encryption.mockResolvedValue(opened("see you there"));
    wrap(<ChatListItem chat={makeChat({ lastMessage: sealed() })} />);
    expect(await screen.findByText("see you there")).toBeInTheDocument();
  });
});

describe("who you're talking to", () => {
  const safety = { number: "12345".repeat(12), verified: false, changed: false, blocked: false };

  it("shows the number to compare, and records that it matched", async () => {
    encryption.mockResolvedValue(safety);
    wrap(<EncryptionDetails chat={makeChat({ encryptedAt: "2026-12-01" })} peer={grace} />);
    expect((await screen.findByLabelText("Security number")).textContent).toBe(safety.number);
    expect(screen.getByText(/still sees who writes to whom/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "They match" }));
    expect(encryption).toHaveBeenCalledWith("verifyPeer", grace._id);
  });

  it("warns when their number changed, more strongly if it had been verified", async () => {
    encryption.mockResolvedValue({ ...safety, changed: true, blocked: true });
    wrap(<KeyChangeBar peer={grace} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/changed since you verified it/);
    await userEvent.click(screen.getByRole("button", { name: "Send anyway" }));
    expect(encryption).toHaveBeenCalledWith("acceptPeer", grace._id);
  });

  it("offers encryption only when both have it set up", () => {
    const { unmount } = wrap(<EncryptionDetails chat={makeChat({ canEncrypt: true })} peer={grace} />);
    expect(screen.getByRole("button", { name: "Turn on encryption" })).toBeInTheDocument();
    unmount();
    wrap(<EncryptionDetails chat={makeChat()} peer={grace} />);
    expect(screen.queryByRole("button", { name: "Turn on encryption" })).toBeNull();
    expect(screen.getByRole("link", { name: "Set up encrypted chats" })).toBeInTheDocument();
  });
});
