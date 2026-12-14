/** Everything an agent can do in the running app, by name. Pages and tools register typed commands while
 * they are mounted; the generic `ui.*` commands (ui.ts) reach everything else by what is on screen.
 * The agent bridge (bridge.ts) and the command palette both run commands from here. */

export interface ParamSpec {
  type: "string" | "number" | "boolean" | "object" | "array";
  description: string;
  required?: boolean;
  enum?: readonly string[];
}

export interface Command {
  name: string;
  description: string;
  params?: Record<string, ParamSpec>;
  /** Shown in the command palette (commands that need arguments are agent-only). */
  palette?: string;
  /** The keyboard shortcut that does the same, shown beside it in the palette. */
  keys?: string;
  run: (args: Record<string, unknown>) => unknown | Promise<unknown>;
}

const commands = new Map<string, Command>();
const listeners = new Set<() => void>();

/** Registers commands until the returned function is called. A later registration of a name replaces it. */
export function registerCommands(list: Command[]): () => void {
  for (const c of list) commands.set(c.name, c);
  listeners.forEach((l) => l());
  return () => {
    for (const c of list) if (commands.get(c.name) === c) commands.delete(c.name);
    listeners.forEach((l) => l());
  };
}

export function onCommandsChanged(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function listCommands() {
  return [...commands.values()].map(({ name, description, params }) => ({ name, description, params: params ?? {} })).sort((a, b) => a.name.localeCompare(b.name));
}

export function paletteCommands() {
  return [...commands.values()].filter((c) => c.palette);
}

export class CommandError extends Error {}

export async function runCommand(name: string, args: Record<string, unknown> = {}) {
  const c = commands.get(name);
  if (!c) {
    const near = [...commands.keys()].filter((k) => k.split(".")[0] === name.split(".")[0]);
    throw new CommandError(`No command "${name}" here.${near.length ? ` Try: ${near.join(", ")}.` : " List them with app_commands."}`);
  }
  for (const [key, spec] of Object.entries(c.params ?? {})) {
    const v = args[key];
    if (v === undefined) {
      if (spec.required) throw new CommandError(`${name}: "${key}" is required (${spec.description}).`);
      continue;
    }
    const actual = Array.isArray(v) ? "array" : typeof v;
    if (actual !== spec.type) throw new CommandError(`${name}: "${key}" must be a ${spec.type}, got ${actual}.`);
    if (spec.enum && !spec.enum.includes(v as string)) throw new CommandError(`${name}: "${key}" must be one of ${spec.enum.join(", ")}.`);
  }
  return await c.run(args);
}
