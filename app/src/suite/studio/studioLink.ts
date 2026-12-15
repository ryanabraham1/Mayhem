import { create } from "zustand";

/** A library log someone asked to see in Studio (Logs page → Open in Studio, or an agent); the shell
 * switches to the Studio page and the page opens it. */
export const useStudioLink = create<{ pending: string | null; openLog: string | null; logsRequested: number; simRequested: number }>(() => ({ pending: null, openLog: null, logsRequested: 0, simRequested: 0 }));
export const openInStudio = (logId: string) => useStudioLink.setState({ pending: logId });
/** Studio asks the shell for the Logs page (its library note links there). */
export const showLogsPage = () => useStudioLink.setState((s) => ({ logsRequested: s.logsRequested + 1 }));
/** Studio is asked to stream the app's own simulation (its NetworkTables) as soon as it runs. */
export const watchSimInStudio = () => useStudioLink.setState({ simRequested: Date.now() });
