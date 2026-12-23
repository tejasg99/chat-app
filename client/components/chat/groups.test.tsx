import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { useAuthStore } from "@/stores/authStore";
import { useGroupStore } from "@/stores/groupStore";
import type { GroupView } from "@/lib/e2ee/groups";
import { grace, makeChat, me } from "@/test/fixtures/messages";
import type { IChat } from "@/types";
import { GroupBar } from "./GroupBar";
import { GroupDetails } from "./GroupDetails";
import { GroupEncryption } from "./GroupEncryption";

const confirmMembers = vi.hoisted(() => vi.fn(async () => {}));
const finishGroup = vi.hoisted(() => vi.fn(async () => {}));
const acceptMemberList = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/groups", async (original) => ({
  ...(await original<typeof import("@/lib/groups")>()),
  confirmMembers,
  finishGroup,
  acceptMemberList,
}));

vi.stubGlobal("matchMedia", () => ({
  matches: false,
  addEventListener: () => {},
  removeEventListener: () => {},
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const linus = { _id: "u-linus", name: "Linus", avatar: "" };
const group = (extra: Partial<IChat> = {}) =>
  makeChat({
    type: "group",
    members: [me, grace, linus],
    admins: [me._id],
    encryptedAt: "2026-12-20",
    epoch: 1,
    ...extra,
  });
const show = (ui: React.ReactElement) =>
  render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
const setView = (view: Partial<GroupView>) =>
  useGroupStore.getState().setView("c-1", {
    status: "ok",
    epoch: 1,
    signer: me._id,
    profile: null,
    unconfirmed: [],
    blocked: [],
    gone: [],
    canSign: true,
    ...view,
  });

beforeEach(() => {
  vi.clearAllMocks();
  useGroupStore.getState().reset();
  useAuthStore.setState({ user: me, status: "authenticated" });
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

describe("the bar above the composer", () => {
  it("isn't there while all is well", () => {
    setView({});
    show(<GroupBar chat={group()} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("names people nobody signed in, and only an admin who agrees lets them in", async () => {
    setView({ unconfirmed: [{ id: linus._id, reason: "new" }] });
    show(<GroupBar chat={group()} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/Linus can't read new messages until you/);
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(confirmMembers).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(confirmMembers).toHaveBeenCalledWith("c-1", [linus._id]);
  });

  it("tells everyone else to wait for an admin", () => {
    setView({ canSign: false, unconfirmed: [{ id: linus._id, reason: "changed" }] });
    show(<GroupBar chat={group()} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/until an admin confirms them/);
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  });

  it("offers to finish a group that isn't set up, and to accept a list it can't check", async () => {
    setView({ status: "missing" });
    const { unmount } = show(<GroupBar chat={group()} />);
    await userEvent.click(screen.getByRole("button", { name: "Finish" }));
    expect(finishGroup).toHaveBeenCalledWith("c-1", [grace._id, linus._id]);
    unmount();
    setView({ status: "unconfirmed", signer: grace._id });
    show(<GroupBar chat={group()} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/signed by Grace Hopper/);
    await userEvent.click(screen.getByRole("button", { name: "Looks right" }));
    expect(acceptMemberList).toHaveBeenCalled();
  });
});

describe("group details", () => {
  it("show the decrypted name, who isn't confirmed, and no history switch", () => {
    useGroupStore.getState().setFace("c-1", { name: "Hiking" });
    setView({ unconfirmed: [{ id: linus._id, reason: "new" }] });
    show(<GroupDetails chat={group()} onOpenProfile={vi.fn()} onAddMembers={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Hiking" })).toBeInTheDocument();
    expect(screen.getByText("Not confirmed")).toBeInTheDocument();
    expect(screen.queryByText("Hide earlier messages")).toBeNull();
    expect(screen.getByRole("heading", { name: "Encrypted" })).toBeInTheDocument();
  });

  it("say what turning encryption on waits for", () => {
    const plain = { encryptedAt: null, name: "Hiking" };
    const { unmount } = show(
      <GroupEncryption chat={group({ ...plain, encryptionWaitsFor: [linus] })} />,
    );
    expect(screen.getByText(/Linus needs to set up encrypted chats/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    unmount();
    show(<GroupEncryption chat={group({ ...plain, canEncrypt: true })} />);
    expect(screen.getByRole("button", { name: "Turn on encryption" })).toBeInTheDocument();
  });
});
