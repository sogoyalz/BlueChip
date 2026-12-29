// supertest listens on every interface, then connects to 127.0.0.1. macOS lets
// another process (a mongod from a parallel suite, say) hold 127.0.0.1 on that
// same port, and the request goes there instead: an occasional 404, "socket
// hang up" or HTTP parse error. Those processes bind IPv4 loopback, so going in
// over IPv6 reaches our server. Linux refuses the overlapping bind outright.
const { prototype } = require("supertest/lib/test") as {
  prototype: { serverAddress(app: unknown, path: string): string };
};
if (process.platform === "darwin") {
  const original = prototype.serverAddress;
  prototype.serverAddress = function (app, path) {
    return original.call(this, app, path).replace("//127.0.0.1:", "//[::1]:");
  };
}
