import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createStore } from "zustand";
import { NT4Observer, type LiveSnapshot } from "./core/nt4.ts";

const OFFLINE: LiveSnapshot = { status: "disconnected", topics: {} };

/**
 * The connection to the robot. Its values arrive up to 20 times a second, so they are in a store
 * (`values`) rather than React state: what reads some of them (useLive) redraws when those change,
 * and the rest of the app does not.
 */
export function useLiveRobot(host: string) {
  const client = useRef<NT4Observer | null>(null),
    topics = useRef<string[]>([]);
  const [values] = useState(() => createStore<LiveSnapshot>(() => OFFLINE));
  useEffect(() => {
    client.current?.disconnect();
    client.current = null;
    values.setState(OFFLINE, true);
    return () => {
      client.current?.disconnect();
      client.current = null;
    };
  }, [host, values]);
  const setTopics = useCallback((next: string[]) => {
    topics.current = next;
    client.current?.setExtraTopics(next);
  }, []);
  const connect = useCallback(() => {
    client.current?.disconnect();
    let next: NT4Observer;
    next = new NT4Observer(host, (value) => {
      if (client.current === next) values.setState(value, true);
    });
    next.setExtraTopics(topics.current);
    client.current = next;
    next.connect();
  }, [host, values]);
  const disconnect = useCallback(() => {
    client.current?.disconnect();
    client.current = null;
    values.setState(OFFLINE, true);
  }, [values]);
  return useMemo(
    () => ({ values, connect, disconnect, setTopics }),
    [values, connect, disconnect, setTopics],
  );
}
