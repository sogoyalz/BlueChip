import os from "os";
import mongoose from "mongoose";

// The driver loads "os" with a dynamic import(), which Jest can't run. It hides
// that error and the server then refuses the connection, so hand it the module.
export const connectTestDatabase = (uri: string) =>
  mongoose.connect(uri, { runtimeAdapters: { os } });
