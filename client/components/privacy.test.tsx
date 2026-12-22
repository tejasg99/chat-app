/** Milestone 13 on screen: privacy settings, requests, invites, private photos. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";

const push = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ message: vi.fn(), error: vi.fn(), success: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: () => true }));

import { queryClient } from "@/lib/queryClient";
import { applyNewMessage, chatKeys, inviteKeys } from "@/lib/chatCache";
import { keepDeviceChoices } from "@/lib/deviceChoices";
import { photoSrc } from "@/lib/config";
import { showMessageNotification } from "@/lib/notifications";
import { describeSystem } from "@/lib/systemMessage";
import { useAuthStore } from "@/stores/authStore";
import { useDeviceStore } from "@/stores/deviceStore";
import { server } from "@/test/msw/server";
import { API } from "@/test/msw/handlers";
import { grace, makeChat, makeMessage, me } from "@/test/fixtures/messages";
import type { IChat } from "@/types";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ChatHeader } from "@/components/chat/ChatHeader";
import { GroupDetails } from "@/components/chat/GroupDetails";
import { ImageMessage } from "@/components/chat/ImageMessage";
import { ReplyPreview } from "@/components/chat/ReplyPreview";
import { RequestBar } from "@/components/chat/RequestBar";
import { RequestsList } from "@/components/chat/Requests";
import { PreferencesSection } from "@/components/settings/PreferencesSection";
import { PrivacySection } from "@/components/settings/PrivacySection";
import { ProfilePanel } from "@/components/user/ProfilePanel";

const ok = <T,>(data: T) =>
  HttpResponse.json({ success: true, statusCode: 200, message: "ok", data });
const show = (ui: React.ReactElement) =>
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{ui}</TooltipProvider>
    </QueryClientProvider>,
  );
const cached = () => queryClient.getQueryData<IChat[]>(chatKeys.list) ?? [];

beforeEach(() => {
  vi.clearAllMocks();
  queryClient.clear();
  useAuthStore.setState({ user: me, accessToken: "token", status: "authenticated" });
});

describe("PrivacySection", () => {
  const saved = () => {
    const bodies: unknown[] = [];
    server.use(
      http.patch(`${API}/users/me/privacy`, async ({ request }) => {
        const body = (await request.json()) as object;
        bodies.push(body);
        return ok({ privacy: { ...me.privacy, ...body } });
      }),
    );
    return bodies;
  };

  it("shows the current settings and saves each change by itself", async () => {
    const bodies = saved();
    show(<PrivacySection />);
    const lastSeen = screen.getByRole("radiogroup", { name: "Last seen and online" });
    expect(within(lastSeen).getByRole("radio", { name: "Contacts" })).toBeChecked();

    await userEvent.click(within(lastSeen).getByRole("radio", { name: "Nobody" }));
    await userEvent.click(screen.getByRole("switch", { name: "Read receipts" }));
    await waitFor(() => expect(bodies).toEqual([{ lastSeen: "nobody" }, { readReceipts: false }]));
    expect(within(lastSeen).getByRole("radio", { name: "Nobody" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Read receipts" })).not.toBeChecked();

    // Choosing what's already chosen saves nothing
    await userEvent.click(within(lastSeen).getByRole("radio", { name: "Nobody" }));
    expect(bodies).toHaveLength(2);
  });

  it("covers every setting", async () => {
    const bodies = saved();
    show(<PrivacySection />);
    for (const name of ["Who can message you", "Who can add you to groups"]) {
      const group = screen.getByRole("radiogroup", { name });
      await userEvent.click(within(group).getByRole("radio", { name: "Nobody" }));
    }
    await userEvent.click(screen.getByRole("switch", { name: "Typing indicator" }));
    await userEvent.click(screen.getByRole("switch", { name: "Find me by email" }));
    await waitFor(() =>
      expect(bodies).toEqual([
        { messages: "nobody" },
        { groups: "nobody" },
        { typing: false },
        { findableByEmail: false },
      ]),
    );
  });

  it("works with the arrow keys", async () => {
    const bodies = saved();
    show(<PrivacySection />);
    const group = screen.getByRole("radiogroup", { name: "Who can message you" });
    within(group).getByRole("radio", { name: "Everyone" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(within(group).getByRole("radio", { name: "Contacts" })).toHaveFocus();
    await waitFor(() => expect(bodies).toEqual([{ messages: "contacts" }]));
  });

  it("puts a setting back when it can't be saved", async () => {
    server.use(
      http.patch(`${API}/users/me/privacy`, () => new HttpResponse(null, { status: 500 })),
    );
    show(<PrivacySection />);
    await userEvent.click(screen.getByRole("switch", { name: "Typing indicator" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByRole("switch", { name: "Typing indicator" })).toBeChecked();
  });
});

describe("RequestBar", () => {
  const chat = makeChat({ request: "incoming", createdBy: grace._id });
  const from = { ...grace };
  beforeEach(() => queryClient.setQueryData(chatKeys.list, [chat]));

  it("accepts", async () => {
    server.use(http.post(`${API}/chats/c-1/accept`, () => ok({ ...chat, request: null })));
    show(<RequestBar chat={chat} from={from} />);
    await userEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(cached()[0].request).toBeNull());
    expect(push).not.toHaveBeenCalled();
  });

  it("deletes", async () => {
    server.use(http.delete(`${API}/chats/c-1/request`, () => ok(null)));
    show(<RequestBar chat={chat} from={from} />);
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(cached()).toEqual([]));
    expect(push).toHaveBeenCalledWith("/chats");
  });

  it("blocks after asking", async () => {
    server.use(http.post(`${API}/users/block/u-grace`, () => ok({ blockedUsers: ["u-grace"] })));
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    show(<RequestBar chat={chat} from={from} />);
    await userEvent.click(screen.getByRole("button", { name: "Block" }));
    expect(cached()).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Block" }));
    await waitFor(() => expect(cached()).toEqual([]));
    expect(useAuthStore.getState().user?.blockedUsers).toEqual(["u-grace"]);
    confirm.mockRestore();
  });

  it("stays put when something goes wrong", async () => {
    server.use(http.post(`${API}/chats/c-1/accept`, () => new HttpResponse(null, { status: 500 })));
    show(<RequestBar chat={chat} from={from} />);
    await userEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(cached()[0].request).toBe("incoming");
  });
});

describe("group invites", () => {
  const invite = {
    chatId: "g-1",
    name: "Hike",
    avatar: "",
    memberCount: 3,
    invitedBy: grace,
    at: "2026-01-01T00:00:00.000Z",
  };

  it.each([
    ["Join Hike", "post", "/invite/accept"],
    ["Decline Hike", "delete", "/invite"],
  ] as const)("%s", async (name, method, path) => {
    queryClient.setQueryData(inviteKeys.list, [invite]);
    const group = makeChat({ _id: "g-1", type: "group", name: "Hike" });
    server.use(http[method](`${API}/chats/g-1${path}`, () => ok(method === "post" ? group : null)));
    show(<RequestsList chats={[]} invites={[invite]} onBack={() => {}} />);
    expect(screen.getByText("Grace Hopper invited you")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name }));
    await waitFor(() => expect(queryClient.getQueryData(inviteKeys.list)).toEqual([]));
    if (method === "post") expect(push).toHaveBeenCalledWith("/chats/g-1");
    else expect(push).not.toHaveBeenCalled();
  });

  it("admins see who was invited and can cancel, and choose what new members see", async () => {
    const group = makeChat({
      _id: "g-1",
      type: "group",
      name: "Hike",
      admins: [me._id],
      hideHistory: true,
      invited: [{ _id: "u-linus", name: "Linus", avatar: "" }],
    });
    let patched: unknown;
    server.use(
      http.delete(`${API}/chats/g-1/members/u-linus`, () => ok({ ...group, invited: [] })),
      http.patch(`${API}/chats/g-1`, async ({ request }) => {
        patched = await request.json();
        return ok({ ...group, hideHistory: false });
      }),
    );
    show(<GroupDetails chat={group} onOpenProfile={() => {}} onAddMembers={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Cancel Linus's invite" }));
    await waitFor(() => expect(cached()[0].invited).toEqual([]));
    await userEvent.click(screen.getByRole("switch", { name: "Hide earlier messages" }));
    await waitFor(() => expect(patched).toEqual({ hideHistory: false }));
  });
});

describe("what's private isn't guessed at", () => {
  const hidden = makeChat({ members: [me, { ...grace }] });

  it("the header says nothing instead of Offline", () => {
    show(<ChatHeader chat={hidden} />);
    expect(screen.queryByText(/offline|last seen/i)).not.toBeInTheDocument();
  });

  it("a profile without presence or a join date shows neither", async () => {
    server.use(http.get(`${API}/users/u-grace`, () => ok({ ...grace })));
    show(<ProfilePanel userId="u-grace" />);
    expect(await screen.findByText("Grace Hopper")).toBeInTheDocument();
    expect(screen.queryByText(/offline|last seen|member since/i)).not.toBeInTheDocument();
  });

  it("a message doesn't give away a read mark its sender keeps private", () => {
    const states = (state: object) => [makeChat({ readStates: [{ user: grace._id, ...state }] })];
    const after = (list: IChat[]) =>
      applyNewMessage(list, makeMessage(), { currentUserId: me._id, viewing: false })![0]
        .readStates[0];
    expect(after(states({}))).toEqual({ user: grace._id });
    expect(after(states({ lastReadAt: null })).lastReadAt).toBe("2026-01-01T10:00:00.000Z");
  });

  it("a quote from before you joined shows no name or text", () => {
    show(
      <ReplyPreview senderName="Unknown" content="" messageType="image" isDeleted={false} isHidden />,
    );
    expect(screen.getByText("A message from before you joined")).toBeInTheDocument();
    expect(screen.queryByText(/unknown|photo/i)).not.toBeInTheDocument();
  });

  it("says who joined by invite", () => {
    const system = { event: "member_joined" as const, targets: [], value: null };
    expect(describeSystem({ ...system, actor: grace }, me._id)).toBe("Grace Hopper joined");
    expect(describeSystem({ ...system, actor: me }, me._id)).toBe("You joined");
  });
});

describe("ImageMessage (S18)", () => {
  const photo = () => within(screen.getByRole("button")).getByRole("img");

  it("asks for a new link when one stops working, and gives up if that fails too", async () => {
    let asked = 0;
    server.use(
      http.get(`${API}/messages/m-1/photo`, () => {
        asked++;
        return ok({ url: "/api/photos/m-1?s=new" });
      }),
    );
    show(<ImageMessage messageId="m-1" src="/api/photos/m-1?s=old" senderName="Grace" />);
    // Straight from its address: /_next/image would keep a copy
    expect(photo()).toHaveAttribute("src", expect.stringMatching(/\/api\/photos\/m-1\?s=old$/));
    fireEvent.error(photo());
    await waitFor(() =>
      expect(photo()).toHaveAttribute("src", expect.stringMatching(/s=new$/)),
    );
    fireEvent.error(photo());
    expect(await screen.findByText("Photo unavailable")).toBeInTheDocument();
    expect(asked).toBe(1);
  });

  it("shows it's gone when there's no new link", async () => {
    server.use(http.get(`${API}/messages/m-1/photo`, () => new HttpResponse(null, { status: 404 })));
    show(<ImageMessage messageId="m-1" src="/api/photos/m-1?s=old" senderName="Grace" />);
    fireEvent.error(photo());
    expect(await screen.findByText("Photo unavailable")).toBeInTheDocument();
  });

  it("loads from the API's own origin when that isn't this one", () => {
    expect(photoSrc("/api/photos/1?s=x", "/api")).toBe("/api/photos/1?s=x");
    expect(photoSrc("/api/photos/1?s=x", "https://api.example.com/api")).toBe(
      "https://api.example.com/api/photos/1?s=x",
    );
    expect(photoSrc("blob:abc", "https://api.example.com/api")).toBe("blob:abc");
  });
});

describe("this device (S34)", () => {
  it("can keep message text out of notifications", async () => {
    const shown: [string, NotificationOptions][] = [];
    class FakeNotification {
      static permission = "granted";
      constructor(title: string, options: NotificationOptions) {
        shown.push([title, options]);
      }
    }
    vi.stubGlobal("Notification", FakeNotification);
    show(<PreferencesSection />);
    const notify = () => showMessageNotification(makeMessage({ content: "secret" }), makeChat(), me._id, () => {});
    notify();
    await userEvent.click(
      screen.getByRole("switch", { name: "Hide message text in notifications" }),
    );
    notify();
    expect(shown.map(([title, o]) => [title, o.body])).toEqual([
      ["Grace Hopper", "secret"],
      ["Grace Hopper", "New message"],
    ]);
    expect(localStorage.getItem("chat2vent:device")).toContain("true");
    useDeviceStore.getState().setHideNotificationText(false);
    vi.unstubAllGlobals();
  });

  it("keeps the theme and device settings through sign-out, and nothing else", async () => {
    localStorage.setItem("Chat2vent-theme", "dark");
    localStorage.setItem("chat2vent:device", "{}");
    localStorage.setItem("something-personal", "x");
    // What the browser does on Clear-Site-Data
    const signOut = keepDeviceChoices(async () => localStorage.clear());
    await signOut;
    expect({ ...localStorage }).toEqual({ "Chat2vent-theme": "dark", "chat2vent:device": "{}" });
    localStorage.clear();

    localStorage.setItem("Chat2vent-theme", "dark");
    await expect(
      keepDeviceChoices(async () => {
        localStorage.clear();
        throw new Error("offline");
      }),
    ).rejects.toThrow("offline");
    expect(localStorage.getItem("Chat2vent-theme")).toBe("dark");
  });
});
