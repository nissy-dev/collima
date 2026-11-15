import type { StorybookConfig } from "@storybook/react-vite";

const config: StorybookConfig = {
  stories: ["../src/web/**/*.stories.tsx"],
  framework: {
    name: "@storybook/react-vite",
    options: {
      // The app's vite.config.ts loads the Cloudflare plugin, which Storybook must not run.
      builder: { viteConfigPath: ".storybook/vite.config.ts" },
    },
  },
};

export default config;
