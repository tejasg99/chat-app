import { z } from "zod";
import { base64Of32, ciphertext } from "./chat.validation.ts";

/**
 * Checked like a message's ciphertext, but kept to the letter: the member list has a hash
 * of it. `ciphertext` writes it out again, with known fields only and in another order.
 */
const exactCiphertext = z.string().superRefine((text, ctx) => {
  const { success, data } = ciphertext.safeParse(text);
  const fields = (json: string) => Object.keys(JSON.parse(json) as object).length;
  if (!success || fields(data) !== fields(text) || JSON.stringify(JSON.parse(text)) !== text) {
    ctx.addIssue({ code: "custom", message: "Invalid member list" });
  }
});

/*
 * A signed member list (M16). `body` is JSON kept as the text that was signed: parsing and
 * writing it again could change it and break the signature. The server checks that it
 * matches what's being asked for; whether to trust it is for each member's device.
 */

const id = z.string().regex(/^[a-f0-9]{24}$/, "Invalid member list");

export const rosterBodySchema = z.strictObject({
  v: z.literal(1),
  chat: id,
  epoch: z.number().int().min(1),
  /** SHA-256 of the list before this one; null in the first */
  prev: base64Of32.nullable(),
  /** The admin who signed it */
  by: id,
  /** Everyone messages are for, invited people included, with their identity keys */
  members: z
    .array(z.strictObject({ id, key: z.string().regex(/^[A-Za-z0-9+/]{43}$/) }))
    .min(1)
    .max(50),
  admins: z.array(id).min(1).max(50),
  /** SHA-256 of the encrypted name and photo, and who encrypted it */
  profile: z.strictObject({ hash: base64Of32, by: id }).nullable(),
});

export const signedRosterSchema = z.object({
  body: z.string({ error: "Invalid member list" }).max(20_000, "Invalid member list"),
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}$/, "Invalid member list"),
  /** The group's name and photo encrypted again, when that changed or someone joins */
  profile: exactCiphertext.optional(),
});

/** Next to a group photo, as form fields */
export const groupProfileSchema = signedRosterSchema.extend({
  profile: exactCiphertext,
  change: z.enum(["name", "photo"]),
  photo: z.enum(["keep", "none", "new"]),
});

export const rosterQuerySchema = z.object({
  since: z.coerce.number().int().min(1).optional(),
});

export type RosterBody = z.infer<typeof rosterBodySchema>;
export type SignedRoster = z.infer<typeof signedRosterSchema>;
