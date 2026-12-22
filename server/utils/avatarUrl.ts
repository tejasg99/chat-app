/** Cloudinary folders whose images belong to one user or group */
const AVATAR_FOLDERS = ["chat-app/avatars/", "chat-app/group-avatars/"];

const parse = (url: string): URL | null => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};

const ownPath = (url: string, cloudName: string): string | null => {
  const parsed = parse(url);
  const prefix = `/${cloudName}/image/upload/`;
  return cloudName &&
    parsed?.protocol === "https:" &&
    parsed.host === "res.cloudinary.com" &&
    parsed.pathname.startsWith(prefix)
    ? parsed.pathname.slice(prefix.length)
    : null;
};

/**
 * A message photo from before Milestone 13, when they were public and the message
 * held their address: that address and its Cloudinary id. Null for anything that
 * isn't in our message folder.
 */
export const ownMessagePhoto = (
  url: string,
  cloudName: string,
): { url: string; publicId: string } | null => {
  const path = ownPath(url, cloudName);
  const start = path?.indexOf("chat-app/messages/") ?? -1;
  if (!path || start === -1) return null;
  const publicId = path.slice(start).replace(/\.[a-z0-9]+$/i, "");
  // Rebuilt without the query, and never a path with escapes in it
  return /^[\w/-]+$/.test(publicId)
    ? { url: new URL(url).origin + new URL(url).pathname, publicId }
    : null;
};

/**
 * True for an avatar the app itself could have set: uploaded to our Cloudinary
 * cloud, kept in memory (development), or a Google profile photo. Anything else
 * was typed in by someone, back when the API accepted a URL (S13).
 */
export const isTrustedAvatar = (url: string, cloudName: string): boolean => {
  if (url.startsWith("/api/uploads/memory/")) return true;
  if (ownPath(url, cloudName) !== null) return true;
  const parsed = parse(url);
  return (
    parsed?.protocol === "https:" &&
    !parsed.port &&
    /^lh\d+\.googleusercontent\.com$/.test(parsed.hostname)
  );
};

/**
 * The public id inside one of our own avatar URLs, or null. Only for backfilling
 * ids onto avatars uploaded before they were stored (scripts/clean-avatars.ts).
 * Never delete by this: a URL says nothing about whose photo it is.
 *   https://res.cloudinary.com/<cloud>/image/upload/[<transforms>/][v123/]chat-app/avatars/abc.jpg
 *   → chat-app/avatars/abc
 */
export const publicIdFromAvatarUrl = (url: string, cloudName: string): string | null => {
  const path = ownPath(url, cloudName);
  const start = path?.indexOf("chat-app/") ?? -1;
  if (!path || start === -1) return null;
  const id = path.slice(start);
  if (!AVATAR_FOLDERS.some((f) => id.startsWith(f))) return null;
  return id.replace(/\.[a-z0-9]+$/i, "");
};
