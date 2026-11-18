/**
 * CI config outside the known CI paths (fix round 3, ADR 0024): files that a workflow or a pipeline at the PR's head names as local run in
 * CI as much as the workflow does, so auto merge refuses a PR that changes them too. Read from GitHub at the head commit with REST. A read
 * that fails or is cut short throws: unknown, so auto merge does not merge.
 */
import { posix } from "node:path";
import { globToRegex } from "./ci-checks.ts";
import { ghFor } from "./list-pr.ts";
import { CI_GLOBS } from "./list-stops.ts";
import { type GhExec, type GitHubRepo, lines } from "./pr.ts";

/** More than this at one head is unknown, so crew does not merge (fix round 4): CI files read, lines parsed, local paths named. */
export const MAX_CI_FILES = 200;
export const MAX_CI_LINES = 20_000;
export const MAX_CI_REFS = 500;
/** Path tests between two turns of the event loop: the panel's server runs on the same loop. */
const SLICE = 2000;

type Kind = "github" | "gitlab" | "azure" | "jenkins";

/** Which CI system reads this file at the top of the repo, if any. */
function kindOf(path: string): Kind | undefined {
	if (/^\.github\/workflows\/[^/]+\.ya?ml$/i.test(path)) return "github";
	if (/^(\.gitlab-ci\.yml|\.gitlab\/.+\.ya?ml)$/i.test(path)) return "gitlab";
	if (/^(azure-pipelines\.yml|\.azure-pipelines\/.+\.ya?ml)$/i.test(path)) return "azure";
	if (/(^|\/)Jenkinsfile$/.test(path)) return "jenkins";
	return undefined;
}

const clean = (ref: string) => posix.normalize(ref.replace(/\\/g, "/")).replace(/^(\.\/|\/)+/, "").replace(/\/+$/, "");
const inRepo = (ref: string) => (ref && ref !== "." && !ref.startsWith("../") ? [ref] : []);

/**
 * The globs one CI file names as local, read wide on purpose (a path named too many only refuses a merge): GitHub's `uses: ./dir` (the
 * folder: an action or a reusable workflow; `./` alone is the action at the repo's top: its action.yml, fix round 4) and an action.yml's
 * own `main`, `pre`, `post` and `image` files, GitLab's `include` (`local:`, and any .yml path that is not a URL), Azure's `template:` (from
 * the repo's top and from the file's folder; `x.yml@repo` is another repo), and a Jenkinsfile's `load`.
 */
export function localRefs(path: string, kind: Kind, text: string): string[] {
	const refs: string[] = [];
	if (kind === "github") {
		for (const m of text.matchAll(/\buses:\s*['"]?\.\/([^\s'"#]*)/g)) {
			const ref = clean(m[1]);
			refs.push(...(ref && ref !== "." ? [ref, `${ref}/**`] : ["action.yml", "action.yaml"]));
		}
		if (/(^|\/)action\.ya?ml$/i.test(path)) for (const m of text.matchAll(/\b(?:main|pre|post|image):\s*['"]?([^\s'"#]+)/g)) if (!m[1].includes("://")) refs.push(...inRepo(clean(posix.join(posix.dirname(path), m[1]))));
	}
	if (kind === "gitlab") for (const m of text.matchAll(/(?:^|['"\s[,])(\/?[\w.*/-]+\.ya?ml)(?=['"\s\],#]|$)/gm)) refs.push(...inRepo(clean(m[1])));
	if (kind === "azure") {
		for (const m of text.matchAll(/\btemplate:\s*['"]?([^\s'"#]+)/g)) if (!m[1].includes("@")) refs.push(...inRepo(clean(m[1])), ...inRepo(clean(posix.join(posix.dirname(path), m[1]))));
	}
	if (kind === "jenkins") for (const m of text.matchAll(/\bload\s*\(?\s*['"]([^'"]+)['"]/g)) refs.push(...inRepo(clean(m[1])));
	return refs;
}

/**
 * The CI globs for one PR: `CI_GLOBS`, plus every file the CI config at `sha` names as local, and what those name in turn (an action's own
 * `uses: ./`, an included or template file). Throws when GitHub cuts the tree short, a file cannot be read, or a cap is passed
 * (`MAX_CI_FILES`, `MAX_CI_LINES`, `MAX_CI_REFS`). It hands the event loop back every `SLICE` path tests. Auto merge keeps the answer per
 * head commit.
 */
export async function ciGlobsAt(origin: GitHubRepo, sha: string, exec: GhExec, cwd: string): Promise<string[]> {
	const { api } = ghFor(origin, exec, cwd);
	const tree = await api(`git/trees/${sha}?recursive=1`, '.truncated, (.tree[] | select(.type == "blob") | {path, sha}) | tojson', false);
	if (!tree.split(/\r?\n/).some((l) => l.trim() === "false")) throw new Error("GitHub gave no whole file tree of the PR's head");
	const blobs = new Map(lines<{ path: string; sha: string }>(tree).map((b) => [b.path, b.sha]));
	const queue = [...blobs.keys()].flatMap((p) => (kindOf(p) ? [{ path: p, kind: kindOf(p)! }] : []));
	const yamls = [...blobs.keys()].filter((p) => /\.ya?ml$/i.test(p)); // what a reference can lead on to
	const globs = new Set(CI_GLOBS);
	const read = new Set<string>();
	let lineCount = 0;
	let tests = 0;
	while (queue.length) {
		const { path, kind } = queue.shift()!;
		if (read.has(path)) continue;
		if (read.add(path).size > MAX_CI_FILES) throw new Error(`more than ${MAX_CI_FILES} CI files to read at the PR's head`);
		const text = await api(`git/blobs/${blobs.get(path)}`, 'if .encoding == "base64" then .content | @base64d else error("no content") end', false);
		if ((lineCount += text.split("\n").length) > MAX_CI_LINES) throw new Error(`more than ${MAX_CI_LINES} lines of CI config at the PR's head`);
		for (const glob of localRefs(path, kind, text).filter((g) => !globs.has(g))) {
			if (globs.add(glob).size > CI_GLOBS.length + MAX_CI_REFS) throw new Error(`more than ${MAX_CI_REFS} local paths named by the CI config at the PR's head`);
			if (kind === "jenkins") continue;
			const re = globToRegex(glob);
			for (const p of yamls) {
				if (re.test(p)) queue.push({ path: p, kind }); // what it names, read the same way
				if (++tests % SLICE === 0) await new Promise((next) => setImmediate(next));
			}
		}
	}
	return [...globs];
}
