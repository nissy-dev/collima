import { describe, expect, it } from "vitest";
import { PROJECT_ID_PATTERN } from "./project-id";

const asBrowsersCompileIt = new RegExp(`^(?:${PROJECT_ID_PATTERN})$`, "v");
const asTheServerChecksIt = /^[a-z0-9][a-z0-9-]{0,62}$/;

describe("PROJECT_ID_PATTERN", () => {
  it.each(["design-system", "a", "x1-2", "a".repeat(63), "Bad ID", "-leading", "UPPER", "a".repeat(64), ""])(
    "accepts %j exactly when the server does",
    (id) => {
      expect(asBrowsersCompileIt.test(id)).toBe(asTheServerChecksIt.test(id));
    },
  );
});
