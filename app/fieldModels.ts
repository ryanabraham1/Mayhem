/** The season field models that ship with the app (scripts/fetch-field-models.mjs → public/ascope): fetched
 * before every build and dev server, once per model. A build fails, saying why, when one can't be had;
 * a dev server goes on without them (the 3D views then download the field, or show the simple one). */
import type { Plugin } from "vite";
import { DEFAULT_OUT, fetchFieldModels } from "../scripts/fetch-field-models.mjs";

export const FIELD_MODELS: string = DEFAULT_OUT;

export function fieldModels(): Plugin {
  return {
    name: "mayhem-field-models",
    async buildStart() {
      if (process.env.VITEST) return;
      try {
        await fetchFieldModels({ log: (m: string) => this.info(m) });
      } catch (e) {
        if (this.meta.watchMode) this.warn(e instanceof Error ? e.message : String(e));
        else this.error(e instanceof Error ? e.message : String(e));
      }
    },
  };
}
