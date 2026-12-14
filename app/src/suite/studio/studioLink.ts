import { create } from "zustand";

/** A library log someone asked to see in Studio (Logs page → Open in Studio, or an agent); the shell
 * switches to the Studio page and the page opens it. */
export const useStudioLink = create<{ pending: string | null }>(() => ({ pending: null }));
export const openInStudio = (logId: string) => useStudioLink.setState({ pending: logId });
