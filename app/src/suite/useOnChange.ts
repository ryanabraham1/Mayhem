import { useEffect, useRef } from "react";

/**
 * Runs `reset` when the page is first opened and whenever `key` changes. A plain effect also runs
 * again each time a kept page (paused by <Activity>) is shown, which would throw its state away.
 */
export function useOnChange(key: unknown, reset: () => void) {
  const ranFor = useRef<{ key: unknown }>(undefined);
  useEffect(() => {
    if (ranFor.current && Object.is(ranFor.current.key, key)) return;
    ranFor.current = { key };
    reset();
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
