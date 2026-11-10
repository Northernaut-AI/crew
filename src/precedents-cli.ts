import { resolve } from "node:path";
import { optionValue } from "./ci.ts";
import { listPrecedents, precedentId, removePrecedent } from "./decisions.ts";
import { shownCommand } from "./engines/durable-gate.ts";

/**
 * `crew precedents [--repo <path>] [--remove <id>[,<id>...]]` (#180): your earlier answers that crew uses before it asks you, one per line
 * (id, decision, command, when, job, repo), or a Remove by id, as the panel's Settings does. A person's command: a step gets none.
 */
export function precedentsMain(args: string[], home: string): string {
	for (let i = 0; i < args.length; i++) {
		if (args[i] === "--repo" || args[i] === "--remove") i++;
		else throw new Error(`unknown argument ${args[i]} (crew precedents [--repo <path>] [--remove <id>[,<id>...]])`);
	}
	const repo = optionValue(args, "--repo");
	const list = listPrecedents(home, repo === undefined ? undefined : resolve(repo));
	const remove = optionValue(args, "--remove");
	if (remove !== undefined) {
		const ids = remove.split(",").map((s) => s.trim()).filter(Boolean);
		if (!ids.length) throw new Error("--remove needs the id of a precedent (crew precedents lists them)");
		const found = ids.map((id) => [id, list.find((p) => precedentId(p) === id)] as const);
		const missing = found.filter(([, p]) => !p).map(([id]) => id);
		if (missing.length) throw new Error(`no precedent with id ${missing.join(", ")}${repo ? ` in ${repo}` : ""}; nothing removed (crew precedents lists them)`);
		for (const [, p] of found) removePrecedent(home, p!.repo, p!.command);
		return found.map(([id, p]) => `removed ${id}: ${p!.decision} ${shownCommand(p!.command)} in ${p!.repo}; crew asks you again next time`).join("\n");
	}
	if (!list.length) return "no precedents: crew asks you about every command the gate could not check";
	return list.map((p) => `${precedentId(p)}  ${p.decision === "granted" ? "granted " : "rejected"}  ${shownCommand(p.command)}  ${p.time.slice(0, 16).replace("T", " ")} UTC  ${p.job}  ${p.repo}${p.sandboxed ? "  (given in the sandbox: used only in a sandbox with no network)" : ""}${p.outcome === "reverted" ? "  (its job was reverted: not used)" : ""}`).join("\n");
}
