import { PiEngine } from "../engine.ts";
import type { Engine } from "../types.ts";

/**
 * Picks the engine from CREW_ENGINE: unset or `pi` is PiEngine; `durable` is the opt-in
 * experimental DurableEngine (local jobs only). The durable module is imported on demand,
 * so a plain checkout without node_modules never loads the Pi Durable packages.
 */
export async function createEngine(opts: { ci: boolean; dropEnv?: string[] }): Promise<Engine> {
	const kind = process.env.CREW_ENGINE || "pi";
	if (kind === "pi") return new PiEngine(undefined, undefined, opts.dropEnv ?? []);
	if (kind === "durable") {
		if (opts.ci) throw new Error("CREW_ENGINE=durable is not allowed with --ci");
		return new (await import("./durable.ts")).DurableEngine();
	}
	throw new Error(`unknown CREW_ENGINE: ${kind}`);
}
