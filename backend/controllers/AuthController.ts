import { Request, Response, CookieOptions } from "express";
import bcrypt from "bcrypt";
import jwt, { JwtPayload } from "jsonwebtoken";
import { UserModel } from "../model/UserModel";
import { BCRYPT_COST } from "../schemas/UserSchema";
import { createSecretToken } from "../util/SecretToken";
import { extractToken } from "../middlewares/AuthMiddleware";
import { log } from "../util/logger";
import { trusted } from "mongoose";

// Shared cookie options for the auth token. httpOnly so an XSS can't read it,
// secure in production (HTTPS only). Logout clears the cookie with the SAME
// options — the browser only removes it when the attributes match.
//
// sameSite is the one attribute the deployment has to decide, because it
// depends on where the three services end up:
//
//   All three under one registrable domain (api. / app. / www.example.com):
//     leave COOKIE_SAMESITE unset. "lax" is first-party on every request and
//     blocks the cross-site vectors "none" would open up. This is the default
//     and the safer choice.
//
//   Unrelated domains (the platform defaults — *.onrender.com for the API,
//     *.netlify.app for the frontends): set COOKIE_SAMESITE=none. Without it
//     the browser simply declines to send the cookie and every authenticated
//     request comes back 401, with nothing in any log to explain why.
const isProd = process.env.NODE_ENV === "production";

const SAME_SITE_VALUES = ["lax", "none", "strict"] as const;
type SameSite = (typeof SAME_SITE_VALUES)[number];

function resolveSameSite(): SameSite {
  const configured = (process.env.COOKIE_SAMESITE ?? "lax").trim().toLowerCase();
  if (!SAME_SITE_VALUES.includes(configured as SameSite)) {
    throw new Error(
      `COOKIE_SAMESITE must be one of ${SAME_SITE_VALUES.join(", ")} — got "${configured}"`,
    );
  }
  // Browsers reject SameSite=None unless Secure is also set, and secure is
  // tied to NODE_ENV. Getting this combination wrong drops the cookie on every
  // single login, so refuse to boot rather than fail silently in the browser.
  if (configured === "none" && !isProd) {
    throw new Error(
      "COOKIE_SAMESITE=none requires NODE_ENV=production — that is what sets " +
        "Secure on the cookie, and browsers reject SameSite=None without it",
    );
  }
  return configured as SameSite;
}

export const TOKEN_COOKIE: CookieOptions = {
  httpOnly: true,
  secure: isProd,
  sameSite: resolveSameSite(),
};
export const TOKEN_MAX_AGE_MS = 12 * 60 * 60 * 1000; // match the JWT's 12-hour lifetime

// A real hash to compare against when the email doesn't exist. Without it,
// "no such user" returns as fast as the DB lookup while a wrong password costs
// a full bcrypt verify — and that timing gap alone tells an attacker which
// email addresses have accounts. Hashed once at boot at the same cost factor
// as stored passwords (BCRYPT_COST) so the two paths take the same time —
// measured at ~390ms either way, against a ~390ms gap before this existed.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync("bluechip-nonexistent-account", BCRYPT_COST);

// Lowercased/trimmed so the lookup matches the schema-normalized stored email.
export const normalizeEmail = (email: string): string => email.trim().toLowerCase();
// Deliberately permissive: reject only obviously non-address input; the
// authoritative check is that the address can actually receive mail, which
// is out of scope for this app.
const looksLikeEmail = (email: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

/** Why a new password can't be used, or null when it can. */
export function newPasswordProblem(password: string): string | null {
  if (password.length > 128) return "Field too long";
  if (password.length < 8) return "Password must be at least 8 characters";
  // bcrypt hashes bytes, not JS characters. Keep legacy login compatible,
  // but never create another password with an unauthenticated suffix.
  if (Buffer.byteLength(password, "utf8") > 72) return "Password must be at most 72 UTF-8 bytes";
  return null;
}

// REGISTER
export const Signup = async (req: Request, res: Response): Promise<void> => {
  try {
    const { email, password, username } = req.body;

    if (!email || !password || !username) {
      res.status(400).json({ success: false, message: "All fields are required" });
      return;
    }
    if (
      typeof email !== "string" ||
      typeof username !== "string" ||
      typeof password !== "string" ||
      email.length > 254 ||
      username.length > 32 ||
      password.length > 128
    ) {
      res.status(400).json({ success: false, message: "Field too long" });
      return;
    }
    if (!username.trim()) {
      res.status(400).json({ success: false, message: "Enter a username" });
      return;
    }
    // Minimum only enforced at signup — existing accounts predating the rule
    // must still be able to log in.
    const problem = newPasswordProblem(password);
    if (problem) {
      res.status(400).json({ success: false, message: problem });
      return;
    }

    const normalizedEmail = normalizeEmail(email);
    if (!looksLikeEmail(normalizedEmail)) {
      res.status(400).json({ success: false, message: "Enter a valid email address" });
      return;
    }

    // 1. Is this email already taken?
    const existingUser = await UserModel.findOne({ email: normalizedEmail });
    if (existingUser) {
      res.status(409).json({ success: false, message: "User already exists" });
      return;
    }

    // 2. Create the user (the pre-save hook hashes the password). Two concurrent
    //    signups for one email can both pass the findOne above; the unique index
    //    then rejects the loser with E11000 — turn that into a clean 409 rather
    //    than a generic 500.
    let user;
    try {
      user = await UserModel.create({ email: normalizedEmail, password, username: username.trim() });
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        res.status(409).json({ success: false, message: "User already exists" });
        return;
      }
      throw err;
    }

    // 3. Sign a token and put it in a cookie
    const token = createSecretToken(user._id, user.tokenVersion);
    res.cookie("token", token, { ...TOKEN_COOKIE, maxAge: TOKEN_MAX_AGE_MS });

    // 4. Tell the frontend it worked. The token lives only in the httpOnly
    //    cookie above — never in the body (and never the password hash).
    res.status(201).json({
      message: "User signed up successfully",
      success: true,
      user: { id: user._id, email: user.email, username: user.username },
    });
  } catch (error) {
    log.error("auth.signup_failed", { err: error as Error });
    res.status(500).json({ message: "Something went wrong. Please try again." });
  }
};

// LOGIN
export const Login = async (req: Request, res: Response): Promise<void> => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      res.status(400).json({ success: false, message: "All fields are required" });
      return;
    }
    // Same shape checks as Signup. Without them a JSON body like
    // {"email": {"$gt": ""}} reaches the Mongo query below as an operator
    // (NoSQL injection) instead of a value.
    if (
      typeof email !== "string" ||
      typeof password !== "string" ||
      email.length > 254 ||
      password.length > 128
    ) {
      res.status(400).json({ success: false, message: "Invalid credentials format" });
      return;
    }

    // 1. Find the user by email (normalized to match the stored form)
    const user = await UserModel.findOne({ email: normalizeEmail(email) });

    // 2. Compare the typed password with the stored hash — or with the dummy
    //    hash when there's no such user, so both paths cost the same bcrypt
    //    verify and the response time reveals nothing about who has an account.
    const auth = await bcrypt.compare(password, user ? user.password : DUMMY_PASSWORD_HASH);
    if (!user || !auth) {
      res.status(401).json({ success: false, message: "Incorrect password or email" });
      return;
    }

    // 3. Correct! Sign a token and set the cookie
    const token = createSecretToken(user._id, user.tokenVersion);
    res.cookie("token", token, { ...TOKEN_COOKIE, maxAge: TOKEN_MAX_AGE_MS });

    // Token lives only in the httpOnly cookie set above, not the body.
    res.status(200).json({ message: "User logged in successfully", success: true });
  } catch (error) {
    log.error("auth.login_failed", { err: error as Error });
    res.status(500).json({ message: "Something went wrong. Please try again." });
  }
};

// LOGOUT — clears the auth cookie AND revokes the token server-side.
//
// Clearing the cookie alone only asks the browser to forget the token; a copy
// captured beforehand would stay valid for the rest of its 12-hour life. The
// schema already carries tokenVersion and every request checks it, so bumping
// it here is what turns logout into real revocation.
//
// Note this revokes the user's OTHER sessions too — logging out anywhere logs
// out everywhere. For an account that can place orders, that's the safer
// default than leaving a captured token live.
//
// Best-effort by design: an expired or forged token has nothing to revoke, and
// a failed bump must not strand the user in a logged-in-looking state. Either
// way the cookie is cleared and the response is 200.
export const Logout = async (req: Request, res: Response): Promise<void> => {
  const token = extractToken(req);
  if (token) {
    try {
      const payload = jwt.verify(token, process.env.TOKEN_KEY as string, {
        algorithms: ["HS256"],
      }) as JwtPayload;
      const version = payload.tv ?? 0;
      await UserModel.updateOne(
        { _id: payload.id, ...(version === 0
          ? { $or: [{ tokenVersion: 0 }, { tokenVersion: trusted({ $exists: false }) }] }
          : { tokenVersion: version }) },
        { $inc: { tokenVersion: 1 } }
      );
    } catch (err) {
      log.warn("auth.revoke_skipped", { reason: (err as Error).message });
    }
  }
  res.clearCookie("token", TOKEN_COOKIE);
  res.status(200).json({ success: true, message: "Logged out" });
};
