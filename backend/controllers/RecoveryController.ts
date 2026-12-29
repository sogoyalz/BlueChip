import { createHash, randomBytes } from "crypto";
import bcrypt from "bcrypt";
import { Request, Response } from "express";
import { UserModel } from "../model/UserModel";
import { BCRYPT_COST } from "../schemas/UserSchema";
import { createSecretToken } from "../util/SecretToken";
import { log } from "../util/logger";
import { newPasswordProblem, normalizeEmail, TOKEN_COOKIE, TOKEN_MAX_AGE_MS } from "./AuthController";

/**
 * Password recovery without email. A signed-in user creates a one-time code and
 * keeps it; the code later sets a new password. There is no mail provider, so a
 * user who loses both the password and the code cannot get back in.
 */

// Crockford base32: no I, L, O or U, so a handwritten code is hard to misread.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 24; // 5 bits each: 120 bits

function newCode(): string {
  // 256 is a multiple of 32, so the low five bits of each byte are uniform.
  const characters = Array.from(randomBytes(CODE_LENGTH), (byte) => ALPHABET[byte & 31]).join("");
  return characters.match(/.{6}/g)!.join("-");
}

function hashCode(typed: string): string {
  const code = typed.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return createHash("sha256").update(code).digest("hex");
}

const fail = (res: Response, status: number, message: string): void => {
  res.status(status).json({ success: false, message });
};

function unexpected(res: Response, event: string, err: unknown): void {
  log.error(event, { err: err as Error });
  fail(res, 500, "Something went wrong. Please try again.");
}

/** Whether the typed password is the signed-in user's. Answers the request itself when it isn't. */
async function confirmPassword(req: Request, res: Response, typed: unknown): Promise<boolean> {
  if (typeof typed !== "string" || !typed || typed.length > 128) {
    fail(res, 400, "Enter your current password");
    return false;
  }
  if (await bcrypt.compare(typed, req.user!.password)) return true;
  // Not a 401: the session is fine, and the dashboard signs people out on a 401.
  fail(res, 403, "Current password is incorrect");
  return false;
}

export const createRecoveryCode = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!(await confirmPassword(req, res, req.body.password))) return;
    const code = newCode();
    // Conditional on the password just confirmed: a reset in between wins.
    const saved = await UserModel.updateOne(
      { _id: req.user!._id, password: req.user!.password },
      { $set: { recoveryCodeHash: hashCode(code), recoveryCodeCreatedAt: new Date() } },
    );
    if (saved.matchedCount === 0) return fail(res, 409, "Your password changed. Sign in again.");
    res.set("Cache-Control", "no-store").status(201).json({ success: true, code });
  } catch (err) {
    unexpected(res, "auth.recovery_code_failed", err);
  }
};

export const changePassword = async (req: Request, res: Response): Promise<void> => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (typeof newPassword !== "string") return fail(res, 400, "Enter a new password");
    const problem = newPasswordProblem(newPassword);
    if (problem) return fail(res, 400, problem);
    if (!(await confirmPassword(req, res, currentPassword))) return;

    // The old recovery code goes too: whoever knew the old password may have made it.
    const user = await UserModel.findOneAndUpdate(
      { _id: req.user!._id, password: req.user!.password },
      {
        $set: { password: await bcrypt.hash(newPassword, BCRYPT_COST) },
        $inc: { tokenVersion: 1 },
        $unset: { recoveryCodeHash: 1, recoveryCodeCreatedAt: 1 },
      },
      { returnDocument: "after" },
    );
    if (!user) return fail(res, 409, "Your password changed. Sign in again.");
    // Every other session just ended; keep this one.
    res.cookie("token", createSecretToken(user._id, user.tokenVersion), { ...TOKEN_COOKIE, maxAge: TOKEN_MAX_AGE_MS });
    res.json({ success: true, message: "Password changed. Other devices were signed out." });
  } catch (err) {
    unexpected(res, "auth.password_change_failed", err);
  }
};

export const resetPassword = async (req: Request, res: Response): Promise<void> => {
  try {
    const { email, code, newPassword } = req.body;
    if (typeof email !== "string" || typeof code !== "string" || typeof newPassword !== "string" ||
        !email || !code || email.length > 254 || code.length > 64) {
      return fail(res, 400, "Enter your email, recovery code and a new password");
    }
    const problem = newPasswordProblem(newPassword);
    if (problem) return fail(res, 400, problem);

    // Hash first, so the time taken doesn't show whether the account exists.
    const password = await bcrypt.hash(newPassword, BCRYPT_COST);
    // Matching and spending the code is one atomic write, so it works only once.
    const user = await UserModel.findOneAndUpdate(
      { email: normalizeEmail(email), recoveryCodeHash: hashCode(code) },
      {
        $set: { password },
        $inc: { tokenVersion: 1 },
        $unset: { recoveryCodeHash: 1, recoveryCodeCreatedAt: 1 },
      },
    );
    if (!user) return fail(res, 400, "Email or recovery code is incorrect");
    res.json({ success: true, message: "Password changed. Log in with your new password." });
  } catch (err) {
    unexpected(res, "auth.password_reset_failed", err);
  }
};
