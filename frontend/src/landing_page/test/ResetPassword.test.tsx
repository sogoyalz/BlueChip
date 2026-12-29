import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { MemoryRouter } from "react-router-dom";
import type { Mock } from "vitest";

vi.mock("axios", () => ({ __esModule: true, default: { post: vi.fn() } }));

import axios from "axios";
import ResetPassword from "../login/ResetPassword";

const post = axios.post as Mock;
const submit = () => {
  render(<MemoryRouter><ResetPassword /></MemoryRouter>);
  for (const [label, value] of [["Email", "a@b.com"], ["Recovery code", "AAAAAA"], ["New password", "new-password"]]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Set new password" }));
};

beforeEach(() => vi.clearAllMocks());

test("sends the code and confirms the change", async () => {
  post.mockResolvedValue({ data: { success: true } });
  submit();
  expect(await screen.findByRole("status")).toHaveTextContent(/password was changed/i);
  expect(post).toHaveBeenCalledWith(expect.stringContaining("/reset-password"),
    { email: "a@b.com", code: "AAAAAA", newPassword: "new-password" }, { withCredentials: true });
});

test("shows why it was refused and lets the user retry", async () => {
  post.mockRejectedValue({ response: { data: { message: "Email or recovery code is incorrect" } } });
  submit();
  expect(await screen.findByRole("alert")).toHaveTextContent("Email or recovery code is incorrect");
  expect(screen.getByRole("button", { name: "Set new password" })).toBeEnabled();
});
