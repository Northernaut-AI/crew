/** The panel's `chat` action (#265, ADR 0031): the argv for `crew chat`. A model call with the gate: never crew-plain, which has none. */
import { messageProblem } from "../chat.ts";
import type { ActionRequest } from "./runner.ts";

/** `jobId` and `repo` are checked by the caller, which passes exactly one that was sent. The words go after `--`, so a message that starts with `-` is still only a message. */
export function chatCommand(r: ActionRequest, jobId: (v: unknown) => string, repoPath: (v: unknown) => string): string[] {
	if (r.profile === "crew-plain") throw new Error("a chat reads the repo with a model, so it needs the permission gate: crew-plain has none");
	if ((r.jobId === undefined) === (r.repo === undefined)) throw new Error("chat needs a jobId (a thread's chat) or a repo (a folder's chat), not both");
	const problem = typeof r.message === "string" ? messageProblem(r.message) : "message is required";
	if (problem) throw new Error(problem);
	return ["chat", ...(r.jobId === undefined ? ["--repo", repoPath(r.repo)] : [jobId(r.jobId)]), "--", r.message as string];
}
