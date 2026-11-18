import { PiEngine } from "../engine.ts";
import { readSettings } from "../settings.ts";
import type { Engine, EngineKind, Job } from "../types.ts";

const ENGINE_KINDS: readonly string[] = ["pi", "durable", "claude"] satisfies EngineKind[];

/** The engine CREW_ENGINE or `fallback` (from `settings.json`, #195) names for a new job (unset: `pi`), which the job saves as `engine` (#194). Any other value throws. */
export function engineKind(env: NodeJS.ProcessEnv = process.env, fallback?: EngineKind): EngineKind {
	const kind = env.CREW_ENGINE || fallback || "pi";
	if (!ENGINE_KINDS.includes(kind)) throw new Error(`unknown CREW_ENGINE: ${kind}`);
	return kind as EngineKind;
}

/**
 * The engine for a new job (`opts.engine`, else `CREW_ENGINE`, else `settings.engine` in `home`, #195), or for `job`: the engine it saved (#194), so its approve and resume never move it to another
 * one; a job saved before has none and follows CREW_ENGINE, never `settings.engine`. `pi` is PiEngine; `durable` is the opt-in experimental DurableEngine (local
 * jobs only); `claude` (#172) runs `anthropic/*` steps on Claude Code and the rest on Pi (local jobs on the crew profile, not crew improve). The durable module is imported on demand, so a plain checkout without node_modules never loads the Pi Durable packages.
 */
export async function createEngine(opts: { ci: boolean; dropEnv?: string[]; job?: Pick<Job, "id" | "engine">; engine?: EngineKind; home?: string; improve?: boolean }): Promise<Engine> {
	const saved: string | undefined = opts.job?.engine;
	if (saved !== undefined && !ENGINE_KINDS.includes(saved)) throw new Error(`job ${opts.job!.id} was started on engine "${saved}", which this crew cannot run: update crew, or reject the job`);
	if (opts.engine !== undefined && !ENGINE_KINDS.includes(opts.engine)) throw new Error(`unknown engine: ${opts.engine}`);
	const fromSettings = !opts.ci && !opts.improve && !opts.job && opts.home ? readSettings(opts.home).engine : undefined;
	const kind = (saved as EngineKind | undefined) ?? opts.engine ?? engineKind(process.env, fromSettings);
	const pi = () => new PiEngine(undefined, undefined, opts.dropEnv ?? []);
	if (kind === "pi") return pi();
	if (opts.ci) throw new Error(`CREW_ENGINE=${kind} is not allowed with --ci`);
	if (kind === "durable") return new (await import("./durable.ts")).DurableEngine();
	// #172: local jobs on the crew profile only. crew improve's trials test edited skills folders; a Claude Code step loads crew's plugin.
	if (opts.improve) throw new Error("crew improve does not run on CREW_ENGINE=claude: its trials run on Pi. Unset CREW_ENGINE for crew improve.");
	if (process.env.CREW_PI_NO_EXTENSIONS === "1") throw new Error("CREW_ENGINE=claude always runs crew's permission gate, so it does not run with crew-plain (CREW_PI_NO_EXTENSIONS=1): use the crew profile, or another engine");
	const { ClaudeEngine, RouterEngine } = await import("./claude.ts");
	return new RouterEngine(new ClaudeEngine({ ...(opts.home ? { home: opts.home } : {}) }), pi());
}

/**
 * Each job's own engine for a Crew that runs many jobs (`crew board`, list runs, #195): made from what the job saved, with `--ci`'s
 * rules and the variables `dropEnvFor` drops (`partsFor`, as `crewFor` does), once per job for this Crew, never one for the process.
 */
export function jobEngine(home: string, dropEnvFor: (job: Pick<Job, "ci">) => string[]): (job: Pick<Job, "id" | "engine" | "ci">) => Promise<Engine> {
	const made = new Map<string, Promise<Engine>>();
	return (job) => {
		const engine = made.get(job.id) ?? createEngine({ ci: !!job.ci, dropEnv: dropEnvFor(job), job, home });
		made.set(job.id, engine);
		return engine;
	};
}
