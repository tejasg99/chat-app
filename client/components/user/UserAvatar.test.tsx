import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { UserAvatar } from "./UserAvatar";

describe("UserAvatar", () => {
  it("shows up to two initials when there is no image", () => {
    render(<UserAvatar name="ada lovelace byron" />);
    expect(screen.getByText("AL")).toBeInTheDocument();
  });

  it("shows the online dot only when online", () => {
    const { rerender } = render(<UserAvatar name="Ada" />);
    expect(screen.queryByLabelText("Online")).not.toBeInTheDocument();

    rerender(<UserAvatar name="Ada" isOnline />);
    expect(screen.getByLabelText("Online")).toBeInTheDocument();
  });
});
