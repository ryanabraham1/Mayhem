import { parseWPILog } from "./core/wpilog.ts";
import { analyze, parseRecordingJSON } from "./core/analysis.ts";
import { packLog, type LogReply, type LogRequest } from "./logTransfer.ts";

const reply = (message: LogReply, transfer: ArrayBuffer[] = []) => self.postMessage(message, { transfer });

self.onmessage = (event: MessageEvent<LogRequest>) => {
  const { id, buffer, name, policy } = event.data;
  try {
    const recording = name.toLowerCase().endsWith(".wpilog")
      ? parseWPILog(buffer, name)
      : parseRecordingJSON(new TextDecoder().decode(buffer));
    const { log, transfer } = packLog({ recording, analysis: analyze(recording, undefined, policy) });
    reply({ id, log, buffer }, [buffer, ...transfer]);
  } catch (error) {
    reply({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
