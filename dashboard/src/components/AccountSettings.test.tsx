import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { Mock } from "vitest";

vi.mock("axios", () => ({
  __esModule: true,
  default: { get: vi.fn(), post: vi.fn(), isAxiosError: (e: { response?: unknown }) => Boolean(e?.response) },
}));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import axios from "axios";
import { toast } from "react-toastify";
import AccountSettings from "./AccountSettings";

const get = axios.get as Mock, post = axios.post as Mock;
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  get.mockResolvedValue({ data: { hasRecoveryCode: false } });
});

test("creates a recovery code from the current password and shows it", async () => {
  post.mockResolvedValue({ data: { code: "AAAAAA-BBBBBB-CCCCCC-DDDDDD" } });
  render(<AccountSettings />);
  await screen.findByText("You don't have a code yet.");
  type("Password", "my-password");
  fireEvent.click(screen.getByRole("button", { name: "Create recovery code" }));
  expect(await screen.findByText("AAAAAA-BBBBBB-CCCCCC-DDDDDD")).toBeInTheDocument();
  expect(post).toHaveBeenCalledWith(expect.stringContaining("/account/recovery-code"), { password: "my-password" }, { withCredentials: true });
});

test("warns that a new code replaces the old one", async () => {
  get.mockResolvedValue({ data: { hasRecoveryCode: true } });
  render(<AccountSettings />);
  expect(await screen.findByText(/makes the old one stop working/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Replace recovery code" })).toBeInTheDocument();
});

test("changing the password removes a code that no longer works from the screen", async () => {
  post.mockResolvedValueOnce({ data: { code: "AAAAAA-BBBBBB-CCCCCC-DDDDDD" } }).mockResolvedValueOnce({ data: {} });
  render(<AccountSettings />);
  type("Password", "my-password");
  fireEvent.click(screen.getByRole("button", { name: /recovery code/ }));
  await screen.findByText("AAAAAA-BBBBBB-CCCCCC-DDDDDD");
  type("Current password", "my-password");
  type(/^New password/, "my-new-password");
  fireEvent.click(screen.getByRole("button", { name: "Change password" }));
  await waitFor(() => expect(screen.queryByText("AAAAAA-BBBBBB-CCCCCC-DDDDDD")).not.toBeInTheDocument());
  expect(screen.getByText("You don't have a code yet.")).toBeInTheDocument();
});

test("shows the server's reason and keeps the form usable", async () => {
  post.mockRejectedValue({ response: { data: { message: "Current password is incorrect" } } });
  render(<AccountSettings />);
  type("Current password", "wrong");
  type(/^New password/, "my-new-password");
  fireEvent.click(screen.getByRole("button", { name: "Change password" }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Current password is incorrect"));
  expect(screen.getByRole("button", { name: "Change password" })).toBeEnabled();
});
