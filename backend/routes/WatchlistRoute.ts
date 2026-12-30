// Each user's saved pairs. One pair is added or removed at a time, in a single
// atomic update, so two open tabs can't overwrite each other's changes.

import { Request, Response, Router } from "express";
import { verifyToken } from "../middlewares/AuthMiddleware";
import { isSupported } from "../config/symbols";
import { UserModel } from "../model/UserModel";
import { log } from "../util/logger";

const router = Router();

// A pair the exchange has since delisted stays stored but isn't shown.
const shown = (watchlist: string[] | undefined) => ({ symbols: (watchlist ?? []).filter(isSupported) });

const change = (operator: "$addToSet" | "$pull") => async (req: Request, res: Response) => {
  const symbol = String(req.params.symbol).toUpperCase();
  if (!isSupported(symbol)) { res.status(404).json({ message: "Unknown market" }); return; }
  try {
    const user = await UserModel.findByIdAndUpdate(
      req.user!._id, { [operator]: { watchlist: symbol } }, { returnDocument: "after" });
    if (!user) { res.status(401).json({ message: "User not found" }); return; }
    res.json(shown(user.watchlist));
  } catch (err) {
    log.error("watchlist.save_failed", { err: err as Error });
    res.status(500).json({ message: "Could not save your watchlist" });
  }
};

router.get("/api/watchlist", verifyToken, (req, res) => { res.json(shown(req.user!.watchlist)); });
router.put("/api/watchlist/:symbol", verifyToken, change("$addToSet"));
router.delete("/api/watchlist/:symbol", verifyToken, change("$pull"));

export default router;
