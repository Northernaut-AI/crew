import { reviewCount } from "../flow-steps.ts";
import type { Job } from "../types.ts";
import { validateCheck } from "./checks.ts";
import type { Check, Edit, EditKind } from "./types.ts";

/** Only skill instructions may change: never extensions, settings, rules or code. */
export const EDITABLE = /^skills\/[a-z0-9-]+\/SKILL\.md$/;
export const MAX_EDITS = 3;
export const MAX_CHECKS = 5;

export function editKind(file: string): EditKind {
	if (file.startsWith("skills/planner/")) return "planner";
	if (file.startsWith("skills/reviewer/")) return "reviewer";
	return "worker";
}

export function coachPrompt(job: Job, skillFiles: string[]): string {
	const cut = (s = "") => (s.length > 4000 ? `${s.slice(0, 4000)}\n[...cut]` : s);
	const steps = job.steps
		.filter((s) => s.status === "done")
		.map((s) => `--- ${s.role} round ${s.round} ---\n${cut(s.output)}`)
		.join("\n\n");
	return [
		"You are the COACH. You are read-only. Study a finished crew job and return two things:",
		"",
		"1. edits: up to 3 small, general improvements to the shared skills, so future jobs need fewer review rounds.",
		"   Each edit changes one skill file; `find` is copied EXACTLY from the file (appears once); `replace` is the new text.",
		"   Small (a sentence or bullet) and general: it must help future tasks, not just this one. If nothing fits, [].",
		"2. checks: up to 5 objective checks that would have caught this job's must-fix items, run from the repo root.",
		"   They must NOT execute repository code. One plain command each, no pipes, redirection, variables or &&. Allowed only:",
		"   test -f|-d|-x|-s|-e <path>; grep [-q -n -E -F -i -c -l -v -w -x] <pattern> <path...>; git diff|status|log|ls-files|show",
		"   with --check --stat --name-only --oneline --porcelain --exit-code; sh -n <file> or bash -n <file> (syntax only).",
		"   Example: {\"name\": \"setup script parses\", \"command\": \"bash -n scripts/setup.sh\"}.",
		"",
		"Read the skill files you want to change (paths are relative to this folder).",
		'Reply with ONLY a ```json block: {"edits": [{"file", "find", "replace", "reason"}], "checks": [{"name", "command"}]}',
		"",
		`Editable skill files: ${skillFiles.join(", ")}`,
		"",
		`Job ${job.id}: ${job.task}`,
		`Review rounds: ${reviewCount(job)}. Final verdict: ${job.verdict ?? "n/a"}. Cost: $${job.costTotal.toFixed(2)}.`,
		"",
		steps,
	].join("\n");
}

/** Edits and checks from the coach's reply, each validated; everything refused is listed with a reason. */
export function parseCoach(reply: string, readFile: (path: string) => string | undefined): { edits: Edit[]; checks: Check[]; rejected: { item: unknown; why: string }[] } {
	const rejected: { item: unknown; why: string }[] = [];
	const block = reply.match(/```json\s*([\s\S]*?)```/)?.[1] ?? reply.match(/\{[\s\S]*\}/)?.[0];
	let parsed: { edits?: unknown; checks?: unknown } = {};
	try {
		parsed = block ? JSON.parse(block) : {};
	} catch {
		rejected.push({ item: block?.slice(0, 200), why: "invalid JSON" });
	}
	const edits: Edit[] = [];
	for (const raw of (Array.isArray(parsed.edits) ? parsed.edits : []).slice(0, MAX_EDITS)) {
		const e = raw as Partial<Edit>;
		const why = editProblem(e, readFile);
		if (why) rejected.push({ item: raw, why });
		else edits.push({ file: normalize(e.file!), find: e.find!, replace: e.replace!, reason: e.reason! });
	}
	const checks: Check[] = [];
	for (const raw of (Array.isArray(parsed.checks) ? parsed.checks : []).slice(0, MAX_CHECKS)) {
		const c = raw as Partial<Check>;
		const why = typeof c?.name === "string" && typeof c.command === "string" ? validateCheck(c.command) : "missing name/command";
		if (why) rejected.push({ item: raw, why });
		else checks.push({ name: c.name!, command: c.command!.trim() });
	}
	return { edits, checks, rejected };
}

function normalize(file: string): string {
	return file.replace(/\\/g, "/").replace(/^\.\//, "");
}

function editProblem(e: Partial<Edit>, readFile: (path: string) => string | undefined): string | undefined {
	if (typeof e?.file !== "string" || typeof e.find !== "string" || typeof e.replace !== "string" || typeof e.reason !== "string") {
		return "missing file/find/replace/reason";
	}
	const file = normalize(e.file);
	if (!EDITABLE.test(file)) return `not an editable skill file: ${file}`;
	const text = readFile(file);
	if (text === undefined) return `file not found: ${file}`;
	const n = e.find ? text.replace(/\r\n/g, "\n").split(e.find.replace(/\r\n/g, "\n")).length - 1 : 0;
	if (n !== 1) return `find text must appear exactly once in ${file} (found ${n})`;
	if (e.replace.length > e.find.length + 600) return "edit too large (keep improvements small)";
	return undefined;
}
