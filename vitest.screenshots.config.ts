import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

const SCREENSHOT_DIR = "demo-screenshots";

export default defineConfig({
  plugins: [react()],
  test: {
    name: "screenshots",
    include: ["src/web/**/*.screenshot.tsx"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
      viewport: { width: 1280, height: 720 },
      screenshotFailures: false,
      expect: {
        toMatchScreenshot: {
          resolveScreenshotPath: ({ root, arg, ext }) => `${root}/${SCREENSHOT_DIR}/${arg}${ext}`,
        },
      },
    },
  },
});
