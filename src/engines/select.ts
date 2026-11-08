import { PiEngine } from "../engine.ts";
import type { Engine, EngineKind, Job } from "../types.ts";

const ENGINE_KINDS: readonly string[] = ["pi", "durable"] satisfies EngineKind[];

/** The engine CREW_ENGINE names for a new job (unset: `pi`), which the job saves as `engine` (#194). Any other value throws. */
export function engineKind(env: NodeJS.ProcessEnv = process.env): EngineKind {
	const kind = env.CREW_ENGINE || "pi";
	if (!ENGINE_KINDS.includes(kind)) throw new Error(`unknown CREW_ENGINE: ${kind}`);
	return kind as EngineKind;
}

/**
 * The engine for a new job (CREW_ENGINE), or for `job`: the engine it saved (#194), so its approve and resume never move it to another
 * one; a job saved before has none and follows CREW_ENGINE. `pi` is PiEngine; `durable` is the opt-in experimental DurableEngine (local
 * jobs only). The durable module is imported on demand, so a plain checkout without node_modules never loads the Pi Durable packages.
 */
export async function createEngine(opts: { ci: boolean; dropEnv?: string[]; job?: Pick<Job, "id" | "engine"> }): Promise<Engine> {
	const saved: string | undefined = opts.job?.engine;
	if (saved !== undefined && !ENGINE_KINDS.includes(saved)) throw new Error(`job ${opts.job!.id} was started on engine "${saved}", which this crew cannot run: update crew, or reject the job`);
	const kind = (saved as EngineKind | undefined) ?? engineKind();
	if (kind === "pi") return new PiEngine(undefined, undefined, opts.dropEnv ?? []);
	if (opts.ci) throw new Error("CREW_ENGINE=durable is not allowed with --ci");
	return new (await import("./durable.ts")).DurableEngine();
}
