import { vi } from "vitest";

/** The Browser Rendering client. Tests set the behaviour of each call. */
export default {
  connect: vi.fn(),
  launch: vi.fn(),
  sessions: vi.fn(),
};
