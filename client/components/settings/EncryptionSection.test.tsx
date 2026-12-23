import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { useAuthStore } from "@/stores/authStore";
import { useEncryptionStore } from "@/stores/encryptionStore";
import { me } from "@/test/fixtures/messages";

const encryption = vi.fn();
vi.mock("@/lib/encryption", () => ({
  encryption: (...args: unknown[]) => encryption(...args),
  pokeEncryption: vi.fn(),
}));
const { EncryptionSection } = await import("./EncryptionSection");
const { newPhrase } = await import("@/lib/e2ee/recovery");

const show = (status: "off" | "locked" | "ready", needsPhrase = false) => {
  useEncryptionStore.setState({ status, needsPhrase });
  render(
    <QueryClientProvider client={queryClient}>
      <EncryptionSection hasPassword />
    </QueryClientProvider>,
  );
};
const phraseOnScreen = async () =>
  within(await screen.findByRole("list", { name: "Recovery phrase" }))
    .getAllByRole("listitem")
    .map((li) => li.textContent!);

beforeEach(() => {
  encryption.mockReset().mockResolvedValue(undefined);
  useAuthStore.setState({ user: me, status: "authenticated" });
});

describe("setting up", () => {
  it("explains the cost first, and turns nothing on until the phrase is checked", async () => {
    const user = userEvent.setup();
    show("off");
    await user.click(screen.getByRole("button", { name: "Set up encrypted chats" }));
    expect(screen.getByText(/your encrypted messages are gone/)).toBeInTheDocument();
    expect(screen.getByText(/still sees who writes to whom/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show my recovery phrase" }));
    const words = await phraseOnScreen();
    expect(words).toHaveLength(12);

    await user.click(screen.getByRole("button", { name: "I've saved them" }));
    expect(screen.queryByText(words.join(" "))).toBeNull();
    const fields = screen.getAllByLabelText(/^Word \d+$/);
    for (const field of fields) await user.type(field, "wrong");
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/right words/);
    expect(encryption).not.toHaveBeenCalled();

    for (const field of fields) {
      const n = Number(document.querySelector(`label[for="${field.id}"]`)!.textContent!.slice(5));
      await user.clear(field);
      await user.type(field, words[n - 1]);
    }
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    expect(encryption).toHaveBeenCalledWith("setup", words.join(" "), false);
    expect(useAuthStore.getState().user?.e2ee).toBe(true);
  });
});

describe("on a new device", () => {
  it("takes the phrase however it's typed, and says when it's wrong", async () => {
    const user = userEvent.setup();
    show("locked");
    const box = screen.getByLabelText("Recovery phrase");
    await user.type(box, "not a phrase");
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/isn't a recovery phrase/);
    expect(encryption).not.toHaveBeenCalled();

    const phrase = newPhrase();
    encryption.mockResolvedValueOnce(false);
    await user.clear(box);
    await user.type(box, `  ${phrase.toUpperCase().replaceAll(" ", "  ")} `);
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByText(/isn't this account's/)).toBeInTheDocument();
    expect(encryption).toHaveBeenCalledWith("unlock", phrase);
  });

  it("asks before starting over", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    show("locked");
    await user.click(screen.getByRole("button", { name: "Start over" }));
    expect(confirm.mock.calls[0][0]).toMatch(/lose every encrypted message/);
    expect(encryption).not.toHaveBeenCalled();
    confirm.mockRestore();
  });
});

describe("once it's on", () => {
  it("asks for the password before it shows a phrase that needs a fresh sign-in", async () => {
    const user = userEvent.setup();
    show("ready");
    encryption.mockResolvedValueOnce(false);
    await user.click(screen.getByRole("button", { name: "New recovery phrase" }));
    expect(await screen.findByText(/Enter your password to change your recovery phrase/)).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Recovery phrase" })).toBeNull();
  });

  it("asks for a phrase that was changed on another device", () => {
    show("ready", true);
    expect(screen.getByText(/was changed on another device/)).toBeInTheDocument();
    expect(screen.getByLabelText("Recovery phrase")).toBeInTheDocument();
  });
});
