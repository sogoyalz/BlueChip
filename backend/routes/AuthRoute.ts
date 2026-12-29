import { Router } from "express";
import { Signup, Login, Logout } from "../controllers/AuthController";
import { changePassword, createRecoveryCode, resetPassword } from "../controllers/RecoveryController";
import { userVerification, verifyToken } from "../middlewares/AuthMiddleware";

const router = Router();

router.post("/signup", Signup);
router.post("/login", Login);
router.post("/logout", Logout); // clears the auth cookie
router.post("/reset-password", resetPassword); // signed out: email + recovery code
router.post("/account/password", verifyToken, changePassword);
router.post("/account/recovery-code", verifyToken, createRecoveryCode);
router.post("/", userVerification); // frontend calls this to check "am I still logged in?"

export default router;
