import { useAuthStore } from "@/stores/authStore";

/**
 * Thin convenience hook — components import from here,
 * not directly from the store, so we have one place to
 * add derived state (e.g. isAdmin) later.
 */
export function useAuth() {
  const user = useAuthStore((s) => s.user);
  const status = useAuthStore((s) => s.status);
  const setUser = useAuthStore((s) => s.setUser);

  return { user, status, isAuthenticated: status === "authenticated", setUser };
}
