/**
 * The encryption library (vodozemac inside matrix-sdk-crypto, docs/encryption.md).
 * It's about 5 MB, so it loads only for people who have encrypted chats set up.
 */
export type CryptoLib = typeof import("@matrix-org/matrix-sdk-crypto-wasm");

let loading: Promise<CryptoLib> | null = null;

export function loadCrypto(): Promise<CryptoLib> {
  loading ??= import("@matrix-org/matrix-sdk-crypto-wasm")
    .then(async (lib) => {
      await lib.initAsync();
      return lib;
    })
    .catch((error) => {
      loading = null; // A failed download can be tried again
      throw error;
    });
  return loading;
}
