import { pct, quantity } from "./format";

test.each([
  [0.00000001, "0.00000001"], // String() gives "1e-8"
  [0.1, "0.1"],
  [1234567.5, "1234567.5"],
  [0, "0"],
  [undefined, "—"],
  [NaN, "—"],
])("quantity %s reads %s", (value, text) => {
  expect(quantity(value)).toBe(text);
});

test("an unknown change is a dash, not +0.00%", () => {
  expect(pct(undefined)).toBe("—");
  expect(pct(0)).toBe("+0.00%");
  expect(pct(-1.234)).toBe("-1.23%");
});
