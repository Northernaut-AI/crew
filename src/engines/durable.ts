import type { Engine, StepRequest, StepResult } from "../types.ts";

/** Experimental Pi Durable engine (opt-in: CREW_ENGINE=durable). Filled in by the next task. */
export class DurableEngine implements Engine {
	runStep(_req: StepRequest): Promise<StepResult> {
		return Promise.reject(new Error("DurableEngine: not implemented"));
	}
}
