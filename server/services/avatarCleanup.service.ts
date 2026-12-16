import { Chat } from "../models/chat.model.ts";
import { User } from "../models/user.model.ts";
import { isTrustedAvatar, publicIdFromAvatarUrl } from "../utils/avatarUrl.ts";

export interface AvatarHolder {
  kind: "user" | "group";
  id: string;
  avatar: string;
}

export interface AvatarReport {
  /** Not ours and not Google's: cleared on apply */
  foreign: AvatarHolder[];
  /** Our uploads from before public ids were stored: given theirs on apply */
  missingId: (AvatarHolder & { publicId: string })[];
  /** The same upload on several profiles, so it isn't clear whose it is: left alone */
  shared: AvatarHolder[];
}

type Row = { _id: unknown; avatar: string; avatarPublicId?: string };

const rowsOf = async (kind: AvatarHolder["kind"]): Promise<(AvatarHolder & Row)[]> => {
  const filter = { avatar: { $nin: ["", null] } };
  const fields = "avatar avatarPublicId";
  const rows =
    kind === "user"
      ? await User.find(filter).select(fields).lean<Row[]>().exec()
      : await Chat.find({ ...filter, type: "group" })
          .select(fields)
          .lean<Row[]>()
          .exec();
  return rows.map((r) => ({ ...r, kind, id: String(r._id) }));
};

/**
 * Finds avatars set before the API stopped accepting URLs (S12, S13), and with
 * `apply` clears the ones that point at other people's servers.
 */
export const cleanAvatars = async (cloudName: string, apply: boolean): Promise<AvatarReport> => {
  const rows = [...(await rowsOf("user")), ...(await rowsOf("group"))];
  const holders = new Map<string, number>();
  for (const row of rows) {
    const id = publicIdFromAvatarUrl(row.avatar, cloudName);
    if (id) holders.set(id, (holders.get(id) ?? 0) + 1);
  }

  const report: AvatarReport = { foreign: [], missingId: [], shared: [] };
  for (const { kind, id, avatar, avatarPublicId } of rows) {
    const holder: AvatarHolder = { kind, id, avatar };
    if (!isTrustedAvatar(avatar, cloudName)) {
      report.foreign.push(holder);
      continue;
    }
    const publicId = publicIdFromAvatarUrl(avatar, cloudName);
    if (!publicId || avatarPublicId) continue;
    if (holders.get(publicId)! > 1) report.shared.push(holder);
    else report.missingId.push({ ...holder, publicId });
  }

  if (apply) {
    // Each write requires the avatar to be the one that was judged, in case it just changed
    const write = async ({ kind, id, avatar }: AvatarHolder, update: Record<string, string>) => {
      if (kind === "user") await User.updateOne({ _id: id, avatar }, { $set: update }).exec();
      else
        await Chat.updateOne({ _id: id, avatar }, { $set: update }, { timestamps: false }).exec();
    };
    for (const h of report.foreign) await write(h, { avatar: "" });
    for (const h of report.missingId) await write(h, { avatarPublicId: h.publicId });
  }
  return report;
};
