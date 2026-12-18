const STYLE_VARIABLE_MAP = {
    "--color-background-primary": "--ssh-bg",
    "--color-background-secondary": "--ssh-surface",
    "--color-background-tertiary": "--ssh-card",
    "--color-text-primary": "--ssh-text",
    "--color-text-secondary": "--ssh-muted",
    "--color-border-primary": "--ssh-border",
    "--color-ring-primary": "--ssh-accent",
    "--font-sans": "--ssh-font-sans",
    "--font-mono": "--ssh-font-mono",
};
export function resolveTheme(theme, prefersDark) {
    if (theme === "dark" || theme === "light")
        return theme;
    return prefersDark ? "dark" : "light";
}
export function resolveLocale(hostLocale, browserLocale) {
    const locale = hostLocale || browserLocale || "en";
    return locale.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}
export function getHostStyleVariables(variables) {
    if (!variables)
        return {};
    const result = {};
    for (const [hostName, appName] of Object.entries(STYLE_VARIABLE_MAP)) {
        const value = variables[hostName];
        if (value)
            result[appName] = value;
    }
    return result;
}
