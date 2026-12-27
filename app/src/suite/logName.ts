/** What a robot log's file name says about it: when it was recorded, the event, and the match. */
export interface LogName {
  time?: Date;
  event?: string;
  match?: string;
}

const MATCH: Record<string, string> = { P: "Practice", Q: "Qualification", E: "Playoff" };
const DAY = "(\\d{4})(\\d{2})(\\d{2})_(\\d{2})(\\d{2})(\\d{2})";
const DASHED = "(\\d{4})-(\\d{2})-(\\d{2})_(\\d{2})-(\\d{2})-(\\d{2})";

/** Each program's naming, with where its groups are. The year may be two digits (AdvantageKit). */
const FORMATS: { pattern: RegExp; time: number; event: number; utc: boolean }[] = [
  // AdvantageKit: akit_26-03-14_10-20-30_casd_q12.wpilog
  { pattern: /^(?:akit|Log)_(\d{2})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})(?:_([^_]*)_([pqe])(\d+)(?![0-9a-zA-Z]))?.*\.(?:wpilog|wpilogxz|rlog)$/, time: 1, event: 7, utc: false },
  // WPILib's DataLogManager: FRC_20260314_172030_CASD_Q12.wpilog
  { pattern: new RegExp(`^(?:WPILIB|FRC)_${DAY}(?:_(.*?)_([PQET])(\\d+))?(?:\\.\\d+)?\\.wpilog$`), time: 1, event: 7, utc: true },
  // REV: REV_20260314_172030_CASD_Q12.revlog
  { pattern: new RegExp(`^REV_${DAY}(?:_(.*?)_([PQET])(\\d+))?\\.revlog$`), time: 1, event: 7, utc: true },
  // FIRST Driver Station 2027, both orders it has used.
  { pattern: new RegExp(`^FIRST_DS_${DAY}(?:\\.\\d+)?(?:_(?:FMS|TIMED)_(.*?)_([NPQET])_(\\d+)(?:\\(\\d+\\))?)?\\.wpilog$`), time: 1, event: 7, utc: true },
  { pattern: new RegExp(`^FIRST_DS_(?:FMS|TIMED)_(.*?)_([NPQET])_(\\d+)(?:\\(\\d+\\))?_${DAY}(?:\\.\\d+)?\\.wpilog$`), time: 4, event: 1, utc: true },
  // Phoenix: CASD_Q12_rio_2026-03-14_10-20-30.hoot
  { pattern: new RegExp(`^(?:(.*?)_([PQE])(\\d+)_)?(?:.+_)?${DASHED}\\.hoot$`), time: 4, event: 1, utc: false },
];

/** Empty when the name follows none of the known patterns. */
export function parseLogName(name: string): LogName {
  for (const { pattern, time, event, utc } of FORMATS) {
    const m = pattern.exec(name);
    if (!m) continue;
    const [year, month, day, hour, minute, second] = m.slice(time, time + 6).map(Number);
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return {};
    const parts = [year < 100 ? 2000 + year : year, month - 1, day, hour, minute, second] as const;
    const kind = MATCH[m[event + 1]?.toUpperCase()];
    return {
      time: utc ? new Date(Date.UTC(...parts)) : new Date(...parts),
      ...(m[event] ? { event: m[event] } : {}),
      ...(kind ? { match: `${kind} ${Number(m[event + 2])}` } : {}),
    };
  }
  return {};
}
