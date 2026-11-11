import { need } from "./cli-args.ts";
import type { Store } from "./store.ts";

/** `crew log <job> [role]`: each step's output, moved out of src/cli.ts for the file limit. */
export function logMain(rest: string[], store: Store): void {
	const job = store.load(need(rest[0]));
	for (const s of job.steps.filter((s) => !rest[1] || s.role === rest[1])) {
		console.log(`\n===== ${s.role} round ${s.round} (${s.model}${s.fallbackFrom ? `, fallback for ${s.fallbackFrom.model}` : ""}, ${s.status}, $${s.cost.toFixed(3)}) =====\n${s.output ?? s.error ?? ""}`);
	}
}
