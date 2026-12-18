import { jsx as _jsx } from "react/jsx-runtime";
const paths = {
    add: "M12 5v14M5 12h14",
    refresh: "M20 10a8 8 0 1 0-2 7M20 4v6h-6",
    panel: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM9 4v16",
    server: "M5 4h14q2 0 2 2v3q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM5 13h14q2 0 2 2v3q0 2-2 2H5q-2 0-2-2v-3q0-2 2-2ZM7 7.5h1M7 16.5h1",
    terminal: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM7 9l3 3-3 3m6 0h4",
    lock: "M5 12q0-2 2-2h10q2 0 2 2v7q0 2-2 2H7q-2 0-2-2ZM8 10V7a4 4 0 0 1 8 0v3M12 15v1",
    edit: "m5 15 11-11q1-1 2 0l2 2q1 1 0 2L9 19l-5 1Zm9-9 4 4",
    remove: "M3 6h18M9 6V3h6v3M6 6l1 14h10l1-14M10 10v6m4-6v6",
    power: "M12 3v9M7 6a8.5 8.5 0 1 0 10 0",
    arrow: "M4 12h15m-6-6 6 6-6 6",
    search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
};
export function Icon({ name, size = 16 }) {
    return _jsx("svg", { "aria-hidden": "true", width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.65", strokeLinecap: "round", strokeLinejoin: "round", children: _jsx("path", { d: paths[name] }) });
}
