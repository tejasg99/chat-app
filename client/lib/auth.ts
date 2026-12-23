import axios from "axios";
import { API_URL, REQUEST_TIMEOUT_MS } from "@/lib/config";
import { useAuthStore } from "@/stores/authStore";
import { useChatStore } from "@/stores/chatStore";
import { useOutboxStore } from "@/stores/outboxStore";
import { usePresenceStore } from "@/stores/presenceStore";
import { useDraftStore } from "@/stores/draftStore";
import { useEncryptionStore } from "@/stores/encryptionStore";
import { queryClient } from "@/lib/queryClient";
import { keepDeviceChoices } from "@/lib/deviceChoices";
import { disconnectSocket } from "@/lib/socket";
import type { ApiResponse, IUser } from "@/types";

// ─── Session lifecycle (browser) ──────────────────────────────────────────────
//
// The refresh token lives in an httpOnly cookie scoped to /api/auth; JS never
// sees it. The access token lives only in memory (authStore). So:
//   - on page load we call /auth/refresh-token to get an access token,
//   - we refresh again shortly before it expires (and on any 401),
//   - every caller shares one in-flight refresh.

interface RefreshData {
  accessToken: string;
  user: IUser;
}

/** Non-secret cookie the server sets alongside the refresh token; read by proxy.ts */
export const SESSION_HINT_COOKIE = "hasSession";

/** Refresh this long before the access token expires */
const REFRESH_LEAD_MS = 60_000;

let refreshPromise: Promise<string> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;

const isBrowser = typeof window !== "undefined";

const authChannel: BroadcastChannel | null =
  isBrowser && "BroadcastChannel" in window ? new BroadcastChannel("chat2vent-auth") : null;

/** True for responses that mean "this session is over", not "the network blipped". */
export function isSessionRejected(error: unknown): boolean {
  const status = (error as { response?: { status?: number } })?.response?.status;
  return status === 401 || status === 403;
}

/**
 * Gets a new access token from the refresh cookie. Concurrent callers share
 * one request. If the server says the session is over, the session is ended
 * locally too; network errors leave it alone so going offline isn't a logout.
 */
export function refreshSession(): Promise<string> {
  if (!refreshPromise) {
    refreshPromise = axios
      .post<ApiResponse<RefreshData>>(`${API_URL}/auth/refresh-token`, {}, { withCredentials: true, timeout: REQUEST_TIMEOUT_MS })
      .then(({ data }) => {
        const result = data.data;
        if (!result?.accessToken) throw new Error("No access token in refresh response");
        const store = useAuthStore.getState();
        if (result.user) store.setSession(result.accessToken, result.user);
        else store.setAccessToken(result.accessToken);
        return result.accessToken;
      })
      .catch((error: unknown) => {
        if (isSessionRejected(error)) endSession();
        throw error;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

/** Signed in through a form: store the session and start the refresh timer. */
export function startSession(accessToken: string, user: IUser): void {
  useAuthStore.getState().setSession(accessToken, user);
}

/**
 * Restores the session on page load. Resolves once the store is
 * authenticated or unauthenticated. Retries while the server is unreachable.
 */
export async function bootstrapSession(): Promise<void> {
  const store = useAuthStore.getState();
  if (store.accessToken && store.user) {
    store.setStatus("authenticated");
    return;
  }
  store.setStatus("loading");
  for (let attempt = 0; ; attempt++) {
    try {
      await refreshSession();
      return;
    } catch (error) {
      if (isSessionRejected(error)) return; // endSession() already ran
      // Offline / server down: wait and try again (max ~10s between tries)
      await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** attempt, 10_000)));
    }
  }
}

/**
 * Clears everything this tab knows about the session. Other tabs are told
 * to do the same unless `broadcast` is false.
 */
export function endSession({ broadcast = true }: { broadcast?: boolean } = {}): void {
  clearTimeout(refreshTimer);
  disconnectSocket();
  useAuthStore.getState().logout();
  // Nothing from this account may survive into the next one
  queryClient.clear();
  useOutboxStore.getState().clear();
  usePresenceStore.getState().reset();
  useDraftStore.getState().clearAll();
  useEncryptionStore.getState().reset();
  useChatStore.getState().setActiveChatId(null);
  if (isBrowser) {
    // The server clears it too; this covers the case where it can't be reached
    document.cookie = `${SESSION_HINT_COOKIE}=; Max-Age=0; path=/`;
  }
  if (broadcast) authChannel?.postMessage("logout");
}

/** Signs out this device (or every device) and goes to /login. */
export async function signOut({ everywhere = false }: { everywhere?: boolean } = {}): Promise<void> {
  // Lazy import: lib/axios imports this module
  const { default: api } = await import("@/lib/axios");
  const { finishBackup, forgetEncryption } = await import("@/lib/encryption");
  const userId = useAuthStore.getState().user?._id;
  await finishBackup();
  try {
    await keepDeviceChoices(() => api.post(everywhere ? "/auth/logout-all" : "/auth/logout"));
  } catch {
    // Still sign out locally
  }
  // The server drops this device too. A session that just runs out keeps it.
  if (userId) await forgetEncryption(userId).catch(() => {});
  endSession();
  window.location.href = "/login";
}

/** Reads `exp` (seconds) from a JWT without verifying it. */
export function tokenExpiry(token: string): number | null {
  try {
    const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return typeof payload.exp === "number" ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** ms until we should refresh a token that expires at `expiresAt` */
export function refreshDelay(expiresAt: number, now = Date.now()): number {
  const remaining = expiresAt - now;
  if (remaining <= 0) return 0;
  // Short-lived tokens (tests, dev) refresh at half-life
  return remaining > 2 * REFRESH_LEAD_MS ? remaining - REFRESH_LEAD_MS : remaining / 2;
}

function scheduleRefresh(token: string | null): void {
  clearTimeout(refreshTimer);
  if (!token) return;
  const expiresAt = tokenExpiry(token);
  if (!expiresAt) return;
  refreshTimer = setTimeout(() => {
    refreshSession().catch(() => {
      // 401 ends the session inside refreshSession; network errors are retried
      // by the next request's 401 handling or the visibility check below
    });
  }, refreshDelay(expiresAt));
}

if (isBrowser) {
  // Tokens used to be persisted by zustand; remove any left behind
  try {
    localStorage.removeItem("auth-store");
  } catch {
    // storage blocked
  }

  // Every new access token re-arms the proactive refresh
  useAuthStore.subscribe((state, prev) => {
    if (state.accessToken !== prev.accessToken) scheduleRefresh(state.accessToken);
  });

  // Background tabs throttle timers; catch up when the tab comes back
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    const { accessToken } = useAuthStore.getState();
    const expiresAt = accessToken ? tokenExpiry(accessToken) : null;
    if (expiresAt && expiresAt - Date.now() < REFRESH_LEAD_MS) refreshSession().catch(() => {});
  });

  // Another tab signed out
  if (authChannel) {
    authChannel.onmessage = (event) => {
      if (event.data === "logout" && useAuthStore.getState().status !== "unauthenticated") {
        endSession({ broadcast: false });
      }
    };
  }
}
