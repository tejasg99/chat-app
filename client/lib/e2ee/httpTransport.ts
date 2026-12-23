import type { RosterEntry } from "./roster";
import type { CryptoAccount, SyncAnswer, Transport } from "./transport";

/** One API call: resolves with the answer's `data`, rejects when it fails */
export type Call = (
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
) => Promise<unknown>;

const query = (params: Record<string, string | null>) =>
  Object.entries(params)
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}=${encodeURIComponent(value!)}`)
    .join("&");

/** The engine's server calls over the API (server/routes/crypto.routes.ts). */
export function httpTransport(call: Call): Transport {
  const post = <T>(path: string, body: unknown = {}) =>
    call("POST", `/crypto${path}`, body) as Promise<T>;
  const get = <T>(path: string) => call("GET", `/crypto${path}`) as Promise<T>;

  return {
    account: (deviceId) => post<CryptoAccount>("/open", { deviceId, groups: true }),
    setup: (body) => post("/setup", body),
    changeRecovery: (body) => post("/recovery", body),
    // `groups`: this app can handle encrypted groups, so they needn't wait for it
    uploadKeys: (deviceId, body) =>
      post("/keys/upload", { deviceId, groups: true, keys: JSON.parse(body) }),
    queryKeys: async (users) => JSON.stringify(await post("/keys/query", { users })),
    claimKeys: async (body) => {
      const { one_time_keys } = JSON.parse(body);
      return JSON.stringify(await post("/keys/claim", { one_time_keys }));
    },
    uploadSignatures: async (body) => void (await post("/keys/signatures", JSON.parse(body))),
    sendToDevice: async (_id, type, body) =>
      void (await post("/to-device", { type, messages: JSON.parse(body) })),
    sync: (token, ack) => post<SyncAnswer>("/sync", { token, ack }),
    putBackup: async (version, body) =>
      void (await call("PUT", "/crypto/backup", { version, rooms: JSON.parse(body).rooms })),
    getBackup: (version, cursor) => get(`/backup?${query({ version, cursor })}`),
    putSpare: async (body) => void (await call("PUT", "/crypto/spare", JSON.parse(body))),
    getSpare: () => get("/spare"),
    spareEvents: (deviceId, cursor) => get(`/spare/events?${query({ deviceId, cursor })}`),
    removeDevice: async () => void (await call("DELETE", "/crypto/device")),
    roster: (chatId, since) =>
      call("GET", `/chats/${chatId}/roster${since ? `?since=${since}` : ""}`) as Promise<
        RosterEntry[]
      >,
  };
}
