import { User } from "../models/user.model.ts";
import type { IUser } from "../types/index.ts";

export const findUserByEmail = async (
  email: string,
  includePassword = false,
): Promise<IUser | null> => {
  const query = User.findOne({ email: email.toLowerCase() });
  if (includePassword) query.select("+password");
  return query.lean<IUser>().exec();
};

export const findUserById = async (id: string): Promise<IUser | null> =>
  User.findById(id).lean<IUser>().exec();

export const findUserByIdWithPassword = async (id: string): Promise<IUser | null> =>
  User.findById(id).select("+password").lean<IUser>().exec();

export const findUserByGoogleId = async (googleId: string): Promise<IUser | null> =>
  User.findOne({ googleId }).lean<IUser>().exec();

export const createUser = async (data: Partial<IUser>): Promise<IUser> => {
  const user = new User(data);
  return user.save();
};

export const linkGoogleAccount = async (userId: string, googleId: string): Promise<IUser | null> =>
  User.findByIdAndUpdate(userId, { googleId }, { returnDocument: "after" }).lean<IUser>().exec();

/**
 * Hands an account with an unverified email to the Google login that proved it
 * owns the address: links it and removes the password in one write.
 */
export const claimAccountWithGoogle = async (
  userId: string,
  googleId: string,
): Promise<IUser | null> =>
  User.findByIdAndUpdate(
    userId,
    { $set: { googleId, emailVerified: true }, $unset: { password: 1, pendingSignup: 1 } },
    { returnDocument: "after" },
  )
    .lean<IUser>()
    .exec();

/** Someone proved they own the address (a link we emailed, or a password reset) */
export const markEmailVerified = async (userId: string): Promise<void> => {
  await User.updateOne(
    { _id: userId },
    { $set: { emailVerified: true }, $unset: { pendingSignup: 1 } },
  ).exec();
};

/** Sets a new password through save() so the pre-save hook hashes it. */
export const setUserPassword = async (userId: string, password: string): Promise<void> => {
  const user = await User.findById(userId).select("+password").exec();
  if (!user) return;
  user.password = password;
  await user.save();
};
