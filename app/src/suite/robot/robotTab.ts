export type RobotTab = "now" | "values" | "specs" | "connection" | "logs";
const TAB_KEY = "mayhem.robot-tab.v1";
export const robotTabs = ["now", "values", "specs", "connection", "logs"] as const;

/** Remember which Robot tab to show next, e.g. before navigating there. */
export function setRobotTab(tab: RobotTab) {
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {}
}
export function savedRobotTab(): RobotTab {
  try {
    const saved = localStorage.getItem(TAB_KEY) as RobotTab | null;
    if (saved && robotTabs.includes(saved)) return saved;
  } catch {}
  return "now";
}
