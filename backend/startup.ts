// Booting through a database outage.
//
// The landing page and dashboard are served by this same process. Exiting when
// MongoDB was unreachable therefore took the whole public site down, and left
// the host restarting it with ever longer gaps. Instead the server listens at
// once, the API answers 503, and the connection is retried until it succeeds.

import { NextFunction, Request, Response } from "express";
import { log } from "./util/logger";

const BASE_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;

// Open by default: tests import the app without booting the server.
let apiReady = true;

export const isApiReady = (): boolean => apiReady;
export const setApiReady = (ready: boolean): void => {
  apiReady = ready;
};

/** Refuses API work until the database and its indexes are in place. */
export function requireApiReady(req: Request, res: Response, next: NextFunction): void {
  // The two probes must keep answering: they are how an outage is seen.
  if (apiReady || req.path === "/livez" || req.path === "/readyz") return next();
  res
    .status(503)
    .set("Retry-After", "30")
    .json({ message: "The service is starting or its database is unavailable. Please try again shortly." });
}

/** Errors that waiting cannot fix: a malformed URL or rejected credentials. */
export function isConfigurationError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  return (
    err.name === "MongoParseError" ||
    code === 18 || // AuthenticationFailed
    code === 8000 // Atlas: bad auth
  );
}

interface RetryOptions {
  /** Checked between attempts, so a shutdown ends the loop. */
  shouldStop?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Retries until connected, with capped exponential backoff.
 * Resolves false if stopped first; rejects only on a configuration error.
 */
export async function connectWithRetry(
  connect: () => Promise<unknown>,
  { shouldStop = () => false, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }: RetryOptions = {}
): Promise<boolean> {
  for (let attempt = 0; !shouldStop(); attempt++) {
    try {
      await connect();
      return !shouldStop();
    } catch (err) {
      if (isConfigurationError(err)) throw err;
      const retryInMs = Math.min(BASE_DELAY_MS * 2 ** attempt, MAX_DELAY_MS);
      log.error("boot.database_unavailable", {
        reason: err instanceof Error ? err.message : String(err),
        attempt: attempt + 1,
        retryInMs,
      });
      await sleep(retryInMs);
    }
  }
  return false;
}
