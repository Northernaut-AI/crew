import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type CostCap, MAX_COST_CAP_USD, repoConfig, UNLIMITED } from "./config.ts";

/** All `key: value` pairs of one section of a flat two-level YAML file (product-pack.yml); the first of a repeated key wins. Template placeholders (`<npm test>`) count as unset. */
export function yamlSection(text: string, section: string): Map<string, string | undefined> {
	const out = new Map<string, string | undefined>();
	let inSection = false;
	for (const line of text.split(/\r?\n/)) {
		if (/^\S/.test(line)) {
			inSection = line.split(":")[0].trim() === section;
			continue;
		}
		const m = inSection ? line.match(/^\s+([\w-]+)\s*:\s*(.*)$/) : null;
		if (!m || out.has(m[1])) continue;
		const raw = m[2].trim();
		const quoted = raw.match(/^(["'])(.*?)\1/);
		const value = quoted ? quoted[2] : raw.replace(/\s+#.*$/, "").trim();
		out.set(m[1], !value || /^<.*>$/.test(value) ? undefined : value);
	}
	return out;
}

/** `section: { key: value }` from a flat two-level YAML file (product-pack.yml). Template placeholders (`<npm test>`) count as unset. */
export function yamlValue(text: string, section: string, key: string): string | undefined {
	return yamlSection(text, section).get(key);
}

function readPack(repo: string): string {
	const file = join(repo, "product-pack.yml");
	return existsSync(file) ? readFileSync(file, "utf8") : "";
}

/**
 * The target repo's test command: product-pack.yml `commands.test`, else package.json's "test" script
 * through the repo's package manager (by lockfile), else undefined (the job then needs a human).
 */
export function resolveTestCommand(repo: string): string | undefined {
	const fromPack = yamlValue(readPack(repo), "commands", "test");
	if (fromPack) return fromPack;
	const pkgFile = join(repo, "package.json");
	if (!existsSync(pkgFile)) return undefined;
	let script: unknown;
	try {
		script = JSON.parse(readFileSync(pkgFile, "utf8"))?.scripts?.test;
	} catch {
		return undefined;
	}
	// npm init's placeholder always fails: it would "reproduce" every bug.
	if (typeof script !== "string" || !script.trim() || /no test specified/.test(script)) return undefined;
	const has = (f: string) => existsSync(join(repo, f));
	// `bun test` is bun's own runner, not the script.
	if (has("bun.lock") || has("bun.lockb")) return "bun run test";
	if (has("pnpm-lock.yaml")) return "pnpm test";
	if (has("yarn.lock")) return "yarn test";
	return "npm test";
}

/**
 * Commands the permission gate may allow without Jev in CI (Pi gets them as CREW_ALLOWED_COMMANDS):
 * product-pack.yml `commands.*` that are real commands, not templates (`<npm ci>`, `npm run repro -- {ticket}`),
 * plus the test command crew itself runs.
 */
export function ciAllowedCommands(repo: string, testCommand: string | undefined): string[] {
	const pack = [...yamlSection(readPack(repo), "commands").values()].filter((c): c is string => !!c && !/<[^>]*>|\{\w+\}/.test(c));
	return [...new Set([...pack, ...(testCommand ? [testCommand] : [])])];
}

/**
 * budgets.per_ticket_usd from product-pack.yml (never above crew's maximum), else the config's cap.
 * With `operatorCap` (--cost-cap): the lowest of it, the pack budget and a number `.crew.json` costCapUsd, each if set. Unlimited
 * (#396, ADR 0041) only when the operator said so and neither of the others sets a number: never from `.crew.json` or the settings alone.
 */
export function ciCostCap(repo: string, fallback: CostCap, operatorCap?: CostCap): CostCap {
	const v = Number(yamlValue(readPack(repo), "budgets", "per_ticket_usd"));
	const pack = Number.isFinite(v) && v > 0 ? Math.min(v, MAX_COST_CAP_USD) : undefined;
	if (operatorCap === undefined && pack === undefined && fallback === UNLIMITED) throw new Error(`a CI job is unlimited only with --cost-cap ${UNLIMITED}: .crew.json or the settings say costCapUsd ${UNLIMITED}`);
	if (operatorCap === undefined) return pack ?? fallback;
	const own = repoConfig(repo)?.costCapUsd;
	const cap = Math.min(operatorCap === UNLIMITED ? Infinity : operatorCap, pack ?? Infinity, typeof own === "number" && own > 0 ? own : Infinity);
	return cap === Infinity ? UNLIMITED : cap;
}
