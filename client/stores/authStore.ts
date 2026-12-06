// stores/authStore.ts
import { create } from "zustand";
import { IUser } from "@/types";

/**
 * idle            nothing checked yet (fresh page load)
 * loading         asking the server for a session (silent refresh)
 * authenticated   access token + user in memory
 * unauthenticated no session; send to /login
 */
export type AuthStatus = "idle" | "loading" | "authenticated" | "unauthenticated";

interface AuthState {
  user: IUser | null;
  /**
   * Short-lived access token. Kept in memory only (never localStorage) so
   * injected scripts can't lift it from storage; a reload gets a new one
   * from the httpOnly refresh cookie (see lib/auth.ts).
   */
  accessToken: string | null;
  status: AuthStatus;

  // Actions
  /** Signed in (login, signup, refresh): token and user together */
  setSession: (token: string, user: IUser) => void;
  setUser: (user: IUser) => void;
  /** Merges fields into the current user (e.g. after a profile or avatar change) */
  updateUser: (patch: Partial<IUser>) => void;
  setAccessToken: (token: string) => void;
  setStatus: (status: AuthStatus) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>()((set) => ({
  user: null,
  accessToken: null,
  status: "idle",

  setSession: (accessToken, user) => set({ accessToken, user, status: "authenticated" }),

  setUser: (user) => set({ user }),

  updateUser: (patch) =>
    set((state) => (state.user ? { user: { ...state.user, ...patch } } : {})),

  setAccessToken: (accessToken) => set({ accessToken }),

  setStatus: (status) => set({ status }),

  logout: () => set({ user: null, accessToken: null, status: "unauthenticated" }),
}));
