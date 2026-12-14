import { describe, it, expect, beforeEach, vi } from "vitest";
import type { ReactNode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { useAuthStore } from "@/stores/authStore";
import { chatKeys } from "@/lib/chatCache";
import { describeSystem } from "@/lib/systemMessage";
import { me, grace, makeChat } from "@/test/fixtures/messages";
import type { IChat, MatchAck } from "@/types";

// The socket's `match:find` reply is whatever the test queues next
const fake = vi.hoisted(() => {
  const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  const socket = {
    emitted: [] as string[],
    nextAck: null as null | (() => Promise<unknown>),
    on(event: string, h: (...args: unknown[]) => void) {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(h);
    },
    off(event: string, h: (...args: unknown[]) => void) {
      handlers.get(event)?.delete(h);
    },
    emit(event: string) {
      socket.emitted.push(event);
    },
    timeout: () => ({
      emitWithAck: (event: string) => {
        socket.emitted.push(event);
        return socket.nextAck ? socket.nextAck() : Promise.resolve({ ok: true, status: "waiting" });
      },
    }),
    serverSends(event: string, payload?: unknown) {
      handlers.get(event)?.forEach((h) => h(payload));
    },
    reset() {
      handlers.clear();
      socket.emitted = [];
      socket.nextAck = null;
    },
  };
  return { socket, push: vi.fn() };
});

vi.mock("@/lib/socket", () => ({ getSocket: () => fake.socket }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: fake.push }) }));

import { RandomMatchModal } from "./RandomMatchModal";

let queryClient: QueryClient;

const renderModal = (onOpenChange = vi.fn()) => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const utils = render(<RandomMatchModal open onOpenChange={onOpenChange} />, { wrapper });
  return { ...utils, onOpenChange };
};

const ack = (res: MatchAck) => {
  fake.socket.nextAck = () => Promise.resolve(res);
};

const matchedChat: IChat = makeChat({ _id: "c-new", members: [me, grace] as never });

beforeEach(() => {
  fake.socket.reset();
  fake.push.mockReset();
  queryClient = new QueryClient();
  useAuthStore.setState({ user: me, status: "authenticated" });
});

describe("RandomMatchModal", () => {
  it("explains matching before anything starts", () => {
    renderModal();
    expect(screen.getByRole("heading", { name: "Meet someone new" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Find someone" })).toBeInTheDocument();
    expect(fake.socket.emitted).toEqual([]);
  });

  it("opens the chat right away when someone is already waiting", async () => {
    ack({ ok: true, status: "matched", chat: matchedChat });
    const { onOpenChange } = renderModal();

    await userEvent.click(screen.getByRole("button", { name: "Find someone" }));

    await waitFor(() => expect(fake.push).toHaveBeenCalledWith("/chats/c-new"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(queryClient.getQueryData<IChat[]>(chatKeys.list)?.map((c) => c._id)).toEqual(["c-new"]);
  });

  it("waits, then opens the chat when the server finds a match", async () => {
    renderModal();
    await userEvent.click(screen.getByRole("button", { name: "Find someone" }));

    expect(await screen.findByText("Looking for someone")).toBeInTheDocument();
    expect(fake.push).not.toHaveBeenCalled();

    act(() => fake.socket.serverSends("match:found", { chat: matchedChat }));
    expect(fake.push).toHaveBeenCalledWith("/chats/c-new");
  });

  it("stops looking on request, and ignores a late match", async () => {
    renderModal();
    await userEvent.click(screen.getByRole("button", { name: "Find someone" }));
    await userEvent.click(await screen.findByRole("button", { name: "Stop looking" }));

    expect(fake.socket.emitted).toContain("match:cancel");
    act(() => fake.socket.serverSends("match:found", { chat: matchedChat }));
    expect(fake.push).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Find someone" })).toBeInTheDocument();
  });

  it("cancels the search when the dialog closes", async () => {
    const { rerender } = renderModal();
    await userEvent.click(screen.getByRole("button", { name: "Find someone" }));
    await screen.findByText("Looking for someone");

    rerender(<RandomMatchModal open={false} onOpenChange={vi.fn()} />);
    expect(fake.socket.emitted).toContain("match:cancel");
  });

  it("shows the server's refusal and offers a retry", async () => {
    ack({ ok: false, error: "You're doing that too fast. Wait a moment and try again." });
    renderModal();
    await userEvent.click(screen.getByRole("button", { name: "Find someone" }));

    expect(await screen.findByText(/doing that too fast/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("random match system message", () => {
  const system = {
    event: "random_match" as const,
    actor: { _id: me._id, name: me.name },
    targets: [{ _id: grace._id, name: grace.name }],
    value: null,
  };

  it("names the other person, whichever side reads it", () => {
    expect(describeSystem(system, me._id)).toBe("You and Grace Hopper were matched at random");
    expect(describeSystem(system, grace._id)).toBe(`You and ${me.name} were matched at random`);
  });
});
