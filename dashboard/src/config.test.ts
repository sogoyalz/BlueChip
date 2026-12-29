import axios, { AxiosError, AxiosResponse } from "axios";

import { LOGIN_URL } from "./config";

/** Answer every request with this status, through axios's real pipeline. */
const respondWith = (status: number) => {
  axios.defaults.adapter = async (config) => {
    const response = { status, data: {}, headers: {}, config, statusText: "" } as AxiosResponse;
    throw new AxiosError("failed", undefined, config, undefined, response);
  };
};

let assigned = "";
beforeEach(() => {
  assigned = "";
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { set href(v: string) { assigned = v; }, get href() { return assigned; } },
  });
});

test("a session that ends mid-visit sends the user to login", async () => {
  respondWith(401);
  await expect(axios.get("/api/orders")).rejects.toThrow();
  expect(assigned).toBe(LOGIN_URL);
});

test.each([403, 409, 500, 503])("a %i is not treated as signed out", async (status) => {
  respondWith(status);
  await expect(axios.get("/api/orders")).rejects.toThrow();
  expect(assigned).toBe("");
});
