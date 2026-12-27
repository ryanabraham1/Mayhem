/** The `/Log<n>` prefix the names of logs opened together carry (see merge.ts). */
export const MERGE_PREFIX_RE = /^\/?Log\d+(?=\/|$)/;

/** The name without a merge prefix (`/Log1/Drive/Pose` → `/Drive/Pose`, `/Log1/DS:enabled` → `DS:enabled`). */
export function removeMergePrefix(key: string) {
  const m = MERGE_PREFIX_RE.exec(key);
  if (!m) return key;
  const rest = key.slice(m[0].length);
  // A key that had no slash of its own ("DS:enabled", "NT:/x") got one from applyPrefix.
  return /^\/[^/]+:/.test(rest) ? rest.slice(1) : rest;
}
