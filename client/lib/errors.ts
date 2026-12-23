/** Shown when the request got no answer from the API (offline, timeout, API down). */
export const UNREACHABLE_MESSAGE = "Can't reach the server. Check your connection and try again";

/**
 * The server's message from an axios error, or `fallback`. With no response
 * at all, or a 5xx that didn't come from our API (the /api proxy couldn't
 * reach it), says the server is unreachable instead.
 */
export function apiErrorMessage(error: unknown, fallback: string): string {
  const response = (error as { response?: { status?: number; data?: unknown } })?.response;
  const message = (response?.data as { message?: unknown } | undefined)?.message;
  if (typeof message === "string" && message) return message;
  if (!response || (response.status ?? 0) >= 500) return UNREACHABLE_MESSAGE;
  return fallback;
}

/** Like apiErrorMessage, for work that may also fail on this device while encrypting. */
export function failureMessage(error: unknown, fallback: string): string {
  const { name, message } = (error ?? {}) as { name?: string; message?: string };
  return name === "EncryptionError" && message ? message : apiErrorMessage(error, fallback);
}

/** True when the API answered with this code in `data.errors` (e.g. "reauth_required") */
export function hasErrorCode(error: unknown, code: string): boolean {
  const errors = (error as { response?: { data?: { data?: { errors?: unknown } } } })?.response
    ?.data?.data?.errors;
  return Array.isArray(errors) && errors.includes(code);
}
