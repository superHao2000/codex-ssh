import { expect, test } from "vitest";
import { getHostStyleVariables, resolveLocale, resolveTheme } from "../../src/app/host-context.js";
import { t } from "../../src/app/messages.js";

test("uses Codex theme when provided and falls back to the system preference", () => {
  expect(resolveTheme("dark", false)).toBe("dark");
  expect(resolveTheme("light", true)).toBe("light");
  expect(resolveTheme(undefined, true)).toBe("dark");
  expect(resolveTheme(undefined, false)).toBe("light");
});

test("maps Codex host style variables to app design tokens", () => {
  expect(getHostStyleVariables({
    "--color-background-primary": "rgb(1, 2, 3)",
    "--color-background-secondary": "rgb(4, 5, 6)",
    "--color-text-primary": "rgb(7, 8, 9)",
    "--color-border-primary": "rgb(10, 11, 12)",
  })).toEqual({
    "--ssh-bg": "rgb(1, 2, 3)",
    "--ssh-surface": "rgb(4, 5, 6)",
    "--ssh-text": "rgb(7, 8, 9)",
    "--ssh-border": "rgb(10, 11, 12)",
  });
  expect(getHostStyleVariables(undefined)).toEqual({});
});

test("selects Chinese for zh locales and English for other or missing locales", () => {
  expect(resolveLocale("zh-CN", "en-US")).toBe("zh-CN");
  expect(resolveLocale("zh-TW", "en-US")).toBe("zh-CN");
  expect(resolveLocale("ja-JP", "zh-CN")).toBe("en");
  expect(resolveLocale(undefined, "zh-CN")).toBe("zh-CN");
  expect(resolveLocale(undefined, "fr-FR")).toBe("en");
  expect(t(resolveLocale("zh-CN", undefined), "title")).toBe("SSH 连接");
  expect(t(resolveLocale("en-US", undefined), "title")).toBe("SSH connections");
});
