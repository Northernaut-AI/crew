/** The panel's PR actions (`merge`, `pr-ready`, `fix-pr`): the argv for the CLI. Moved here from src/panel/runner.ts for its file limit. */
import { FULL_SHA } from "../pr.ts";
import type { ActionRequest } from "./runner.ts";

const flag = (v: unknown, name: string): boolean => {
	if (v !== undefined && typeof v !== "boolean") throw new Error(`${name} must be true or false`);
	return v === true;
};

/** `reviews` (#132) and `conflicts` (#94) pick what a fix job fixes: one at most. `repo` is checked by the caller. */
export function prCommand(r: ActionRequest, repo: string): string[] {
	if (typeof r.pr !== "number" || !Number.isInteger(r.pr) || r.pr < 1) throw new Error("pr must be a whole number above 0");
	const [reviews, conflicts] = [flag(r.reviews, "reviews"), flag(r.conflicts, "conflicts")];
	if (reviews && conflicts) throw new Error("choose one of reviews and conflicts");
	const base = [r.action, "--repo", repo, "--pr", String(r.pr), ...(reviews ? ["--reviews"] : []), ...(conflicts ? ["--conflicts"] : [])];
	if (r.action === "pr-ready") return base;
	if (r.action === "fix-pr" && r.sha === undefined) return base;
	if (typeof r.sha !== "string" || !FULL_SHA.test(r.sha)) throw new Error("sha must be a full commit id");
	if (r.action === "fix-pr") return [...base, "--sha", r.sha]; // the PR's code as the person saw it on the card (#90)
	if (r.method !== undefined && !["squash", "merge", "rebase"].includes(r.method)) throw new Error("method must be squash, merge or rebase");
	return [...base, "--sha", r.sha, ...(r.method ? ["--method", r.method] : [])];
}
