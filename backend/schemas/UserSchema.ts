import { Schema } from "mongoose";
import bcrypt from "bcrypt";

// bcrypt work factor for stored passwords. Exported because the login path
// hashes a dummy password at the SAME cost to keep "no such user" and "wrong
// password" indistinguishable by timing — if this number changes and that one
// doesn't, the two paths diverge and the timing channel silently reopens.
export const BCRYPT_COST = 12;

export interface IUser {
  email: string;
  username: string;
  password: string;
  createdAt: Date;
  // Bumped to invalidate every token already issued to this user (logout-
  // everywhere / password reset). A token whose tv claim is behind the stored
  // value is rejected even before it expires. Defaults to 0 for existing docs.
  tokenVersion: number;
  // SHA-256 of the one-time recovery code. The code is 120 random bits, so a
  // slow hash would add nothing. Never loaded unless a query asks for it.
  recoveryCodeHash?: string;
  recoveryCodeCreatedAt?: Date;
  // Pairs this user starred, e.g. ["BTCUSD"]. Theirs alone, unlike the shared
  // exchange account. Accounts created before the field read as empty.
  watchlist: string[];
}

export const UserSchema = new Schema<IUser>({
  // Normalize so "A@x.com" and "a@x.com" can't become two distinct accounts;
  // the unique index then enforces one account per address.
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  username: { type: String, required: true },
  password: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
  tokenVersion: { type: Number, default: 0 },
  recoveryCodeHash: { type: String, select: false },
  recoveryCodeCreatedAt: { type: Date },
  watchlist: { type: [String], default: [] },
});

// Runs automatically RIGHT BEFORE a user is saved.
// Only hashes when the password itself changed — otherwise any later
// save() (e.g. after bumping tokenVersion) would hash the hash and
// permanently lock the user out.
export async function hashPasswordHook(this: {
  isModified(path: string): boolean;
  password: string;
}): Promise<void> {
  if (!this.isModified("password")) return;
  this.password = await bcrypt.hash(this.password, BCRYPT_COST);
}

UserSchema.pre("save", hashPasswordHook);
