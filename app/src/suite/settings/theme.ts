export const accents = ["Purple", "Blue", "Teal", "Rose"] as const;
export type Accent = (typeof accents)[number];
export type ThemeChoice = "light" | "dark" | "system";
