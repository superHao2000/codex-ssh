export default {
  testDir: "./tests/e2e",
  testMatch: "**/*.e2e.ts",
  use: {
    headless: true,
    channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL,
  },
};
