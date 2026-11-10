/** The panel's Run benchmark (#228): the estimate its sheet shows, and the `crew bench` argv it runs. Moved out of runner.ts and server.ts for their file limit. */
import { pickBenchJobs } from "../bench.ts";
import { IMPROVE_CAP_USD } from "../improve/trial.ts";
import { settingsConfigFor } from "../settings.ts";
import { benchPlan } from "../stats-cli.ts";
import { Store } from "../store.ts";
import type { ActionRequest } from "./runner.ts";

/** What `crew bench` replays by default (the newest finished jobs it can), at its default cap, as the CLI prints it before `--yes`. */
export const benchEstimate = (home: string) => benchPlan(pickBenchJobs(new Store(home)), IMPROVE_CAP_USD, settingsConfigFor(home));

/** `crew bench --jobs <ids> --yes`: exactly the jobs the sheet showed, not the newest ones at the time of the tap. `jobId` checks each id. */
export function benchCommand(r: ActionRequest, jobId: (v: unknown) => string): string[] {
	if (!Array.isArray(r.jobs) || !r.jobs.length || r.jobs.length > 50) throw new Error("jobs must be a list of 1 to 50 job ids");
	return ["bench", "--jobs", r.jobs.map(jobId).join(","), "--yes"];
}
