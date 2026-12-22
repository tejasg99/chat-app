import { Request, Response } from "express";
import {
  getProfileService,
  getUserProfileService,
  updatePrivacyService,
  updateProfileService,
  setAvatarService,
  blockUserService,
  unblockUserService,
  searchUsersService,
  getBlockedUsersService,
  deleteAccountService,
  setBanService,
} from "../services/user.service.ts";
import { uploadAvatarService } from "../services/upload.service.ts";
import {
  updateProfileSchema,
  updatePrivacySchema,
  searchUsersSchema,
  deleteAccountSchema,
  banSchema,
  unbanSchema,
} from "../validations/user.validation.ts";
import { userHasPassword } from "../repositories/user.repository.ts";
import { clearSessionCookies, clearSiteData } from "../utils/authCookies.ts";
import { isRecentlyAuthenticated } from "../services/session.service.ts";
import { asyncHandler } from "../utils/asyncHandler.ts";
import { createApiResponse } from "../utils/ApiResponse.ts";
import { ApiError } from "../utils/ApiError.ts";
import { toSelfUser } from "../utils/serializers.ts";
import { exportMyDataService } from "../services/dataExport.service.ts";

export const getProfile = asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!._id.toString();
  const [user, hasPassword] = await Promise.all([
    getProfileService(userId),
    userHasPassword(userId),
  ]);

  res
    .status(200)
    .json(createApiResponse(200, "Profile fetched", toSelfUser(user, { hasPassword })));
});

export const getUserProfile = asyncHandler(async (req: Request, res: Response) => {
  const userId = req.params.userId as string;
  // Never email, block list or role (S1), and less for strangers (S21)
  const profile = await getUserProfileService(userId, req.user!._id.toString());
  res.status(200).json(createApiResponse(200, "Profile fetched", profile));
});

// ─── PATCH /api/users/me/privacy — Who can see and reach you ─────────────────
export const updatePrivacy = asyncHandler(async (req: Request, res: Response) => {
  const parsed = updatePrivacySchema.safeParse(req.body ?? {});
  if (!parsed.success) throw parsed.error;

  const privacy = await updatePrivacyService(req.user!._id.toString(), parsed.data);
  res.status(200).json(createApiResponse(200, "Privacy settings updated", { privacy }));
});

export const updateProfile = asyncHandler(async (req: Request, res: Response) => {
  const parsed = updateProfileSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  const user = await updateProfileService(req.user!._id.toString(), parsed.data);

  res.status(200).json(createApiResponse(200, "Profile updated", toSelfUser(user)));
});

// ─── POST /api/users/me/avatar — Upload a new avatar ─────────────────────────
export const uploadAvatar = asyncHandler(async (req: Request, res: Response) => {
  if (!req.file) throw new ApiError(400, "No image file provided");

  const result = await uploadAvatarService(req.file.buffer);

  const user = await setAvatarService(req.user!._id.toString(), result);

  // Return the whole updated user so the client can merge it into its state
  res.status(200).json(createApiResponse(200, "Avatar uploaded successfully", toSelfUser(user)));
});

export const blockUserHandler = asyncHandler(async (req: Request, res: Response) => {
  const { targetId } = req.params;
  const blockedUsers = await blockUserService(req.user!._id.toString(), targetId as string);

  res.status(200).json(createApiResponse(200, "User blocked successfully", { blockedUsers }));
});

export const unblockUserHandler = asyncHandler(async (req: Request, res: Response) => {
  const { targetId } = req.params;
  const blockedUsers = await unblockUserService(req.user!._id.toString(), targetId as string);

  res.status(200).json(createApiResponse(200, "User unblocked successfully", { blockedUsers }));
});

// ─── GET /api/users/me/blocked — People you've blocked ───────────────────────
export const getBlockedUsers = asyncHandler(async (req: Request, res: Response) => {
  const users = await getBlockedUsersService(req.user!._id.toString());
  res.status(200).json(createApiResponse(200, "Blocked users fetched", users));
});

// ─── DELETE /api/users/me — Delete your account ──────────────────────────────
export const deleteAccount = asyncHandler(async (req: Request, res: Response) => {
  const parsed = deleteAccountSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw parsed.error;

  const userId = req.user!._id.toString();
  // A password account confirms with its password (checked by the service). A
  // Google-only one, which has nothing to type, must have gone through Google
  // again in this session lately (S31).
  if (!(await userHasPassword(userId)) && !(await isRecentlyAuthenticated(req.sessionId))) {
    throw new ApiError(403, "Confirm it's you with Google first", ["reauth_required"]);
  }
  await deleteAccountService(userId, parsed.data.password, {
    deleteMessages: parsed.data.deleteMessages,
  });
  clearSessionCookies(res);
  clearSiteData(res);
  res.status(200).json(createApiResponse(200, "Account deleted"));
});

// ─── POST / DELETE /api/admin/users/:userId/ban — Moderation ─────────────────
const setBan = (banned: boolean) =>
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = (banned ? banSchema : unbanSchema).safeParse(req.body ?? {});
    if (!parsed.success) throw parsed.error;
    await setBanService(req.user!, req.params.userId as string, banned, parsed.data.reason ?? "");
    res.status(200).json(createApiResponse(200, banned ? "User banned" : "User unbanned"));
  });

export const banUser = setBan(true);
export const unbanUser = setBan(false);

// ─── GET /api/users/search?q=&limit= ─────────────────────────────────────────
// Searches by name, or by email when the whole address is typed.
// Excludes: self, blocked users, system-blocked accounts
export const searchUsers = asyncHandler(async (req: Request, res: Response) => {
  const parsed = searchUsersSchema.safeParse(req.query);
  if (!parsed.success) throw parsed.error;

  const users = await searchUsersService(
    parsed.data.q,
    req.user!._id.toString(),
    parsed.data.limit,
  );

  res.status(200).json(createApiResponse(200, "Search results", users));
});

// ─── GET /api/users/me/export — Everything the account holds about you (S37) ──
export const exportMyData = asyncHandler(async (req: Request, res: Response) => {
  const data = await exportMyDataService(req.user!._id.toString(), req.sessionId);
  res.set("Cache-Control", "private, no-store");
  res.set("Content-Disposition", 'attachment; filename="chat2vent-data.json"');
  res.status(200).json(data);
});
