/**
 * The start-of-session markers northernaut-pi sends (ADR 0008 decision 6, #250) and the refusals crew draws from them. Pi 1.5.2 puts each
 * marker in the JSON stream as one `message_end` with role `custom` (`customType`, `details`), after the user message and before the first
 * assistant message. Crew reads only that event's type, role and `details`, never assistant text or a tool result, so a worker cannot write
 * a marker. The marker is evidence of a known setup (the step starts with `--no-extensions` and crew's own `-e` files), not a boundary.
 */

export const SANDBOX_MARKER = "northernaut.sandbox-bash";
export const GATE_MARKER = "northernaut.gate";
const NO_BASH_REASON = "no-bash-tool";
/** The first GATE_RULES_SCHEMA whose gate writes CREW_GATE_LOG and ends refusals with a rule id. */
export const GATE_LOG_SCHEMA = 3;

/**
 * The variables crew sends whose silent loss would loosen a step: the gate must echo each with the count crew sent, else the step is
 * refused. Only a variable crew really sent counts, so a step that sends none of these needs no gate marker (an older gate stays usable).
 * CREW_COMMAND_RULES counts only when it holds block, ask, allow or outside rows: the gate echoes what it read in the marker's own fields (`rules`, `rows`, `outside`, `off`, `offIgnored`, `rowsIgnored`), not in `vars`.
 * An `off` or `list`/`run` that a gate drops only asks more, so a value with just those needs no marker. crew never sends `exposes` or `runsCode` (northernaut-pi #101).
 */
export const COMMAND_RULES_VAR = "CREW_COMMAND_RULES";
export const RESTRICTING_VARS: readonly string[] = [COMMAND_RULES_VAR];
/** The first GATE_RULES_SCHEMA whose gate reads CREW_COMMAND_RULES (northernaut-pi c189c06, ADR 0008 phase 2b). */
export const COMMAND_RULES_SCHEMA = 3;
/** The first GATE_RULES_SCHEMA whose gate has the allow list and names its classes in the marker's `listClasses` (northernaut-pi e9a7596, ADR 0008 phase 3b). */
const LIST_SCHEMA = 4;
/**
 * Sent variables whose loss only makes a gate ask more (ADR 0008 decision 6, item 4): a missing or silent gate marker is warned about and the step runs.
 * CREW_TIER2_EXCLUDE removes built-in entries and CREW_TIER2_OFF (ADR 0036) turns the rest off, so a gate that drops either is stricter, never looser.
 */
export const ADVISORY_VARS: readonly string[] = ["CREW_TIER2_EXCLUDE", "CREW_TIER2_OFF"];

/** What crew sent in CREW_COMMAND_RULES, as counts: `rows` and `off` are undefined when the value has no such field. */
export interface RulesSent {
	block: number;
	ask: number;
	allow: number;
	outside: number;
	rows?: true;
	off?: number;
	/** The ids of the outside rows crew sent with `do: "allow"`: the only rows a gate may report as ignored (`rowsIgnored`). */
	outsideAllow?: string[];
	list?: number;
	run?: number;
	/** How many `off` ids are allow-list rows (`list:<name>`): the owner turned those off. */
	listOff?: number;
}

/** An id of an allow-list row of the gate (`GATE_ROWS` kind `list`), by its form: for crew's own text, and before the gate's rules are loaded. */
export const isListId = (id: unknown): boolean => typeof id === "string" && id.startsWith("list:");

/** The counts in the value crew built for a step (a JSON object it made itself), or undefined when it sent none. */
export function commandRulesSent(env: NodeJS.ProcessEnv): RulesSent | undefined {
	if (env[COMMAND_RULES_VAR] === undefined) return undefined;
	const v = JSON.parse(env[COMMAND_RULES_VAR]) as { rows?: { do: string }[]; outside?: { id: string; do: string }[]; off?: unknown[]; list?: number; run?: number };
	const count = (d: string) => (v.rows ?? []).filter((r) => r.do === d).length;
	return { block: count("block"), ask: count("ask"), allow: count("allow"), outside: v.outside?.length ?? 0, ...(v.rows ? { rows: true as const } : {}), ...(v.off ? { off: v.off.length } : {}), ...(v.off?.some(isListId) ? { listOff: v.off.filter(isListId).length } : {}), ...(v.outside?.some((r) => r.do === "allow") ? { outsideAllow: v.outside.filter((r) => r.do === "allow").map((r) => r.id) } : {}), ...(v.list !== undefined ? { list: v.list } : {}), ...(v.run !== undefined ? { run: v.run } : {}) };
}

/** What a step needs from the markers: a sandbox marker (the step runs in a container) and, for each restricting variable crew sent, how many entries it held. */
export interface MarkerExpect {
	sandbox: boolean;
	/** The sandboxed step has no bash in `--tools`: Pi reports `no-bash-tool` (bash cannot run at all, which is safe) instead of an active sandbox. */
	noBash?: boolean;
	restricting: Readonly<Record<string, number>>;
	/** With `restricting` naming CREW_COMMAND_RULES: the counts crew sent in it. */
	rules?: RulesSent;
}

/** The restricting variables in a step's environment, with their entry counts (a value crew itself built is a JSON list). */
export function restrictingSent(env: NodeJS.ProcessEnv, vars: readonly string[] = RESTRICTING_VARS): Record<string, number> {
	const sent = (v: string): number | undefined => {
		if (env[v] === undefined) return undefined;
		if (v !== COMMAND_RULES_VAR) return (JSON.parse(env[v]) as unknown[]).length;
		const r = commandRulesSent(env);
		return r && r.block + r.ask + r.allow + r.outside > 0 ? r.block + r.ask + r.allow + r.outside : undefined;
	};
	return Object.fromEntries(vars.flatMap((v): [string, number][] => {
		const n = sent(v);
		return n === undefined ? [] : [[v, n]];
	}));
}

/** One line of a marker's own words: no control characters, at most 120 characters. */
const said = (v: unknown): string => String(v).replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, 120);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The markers one run's stream carried, as they came. */
export class Markers {
	readonly sandbox: unknown[] = [];
	readonly gate: unknown[] = [];
	/** The first event where a tool could follow has come (the first assistant message_start or tool call). The verdict is then taken (src/pi-json.ts) and kept: a marker that comes later is no evidence of the setup that tool ran in. */
	checkpoint = false;

	/** The markers so far, in a set of their own: later ones do not reach it. */
	copy(): Markers {
		const m = new Markers();
		m.sandbox.push(...this.sandbox);
		m.gate.push(...this.gate);
		return m;
	}

	add(customType: unknown, details: unknown): void {
		if (customType === SANDBOX_MARKER) this.sandbox.push(details);
		else if (customType === GATE_MARKER) this.gate.push(details);
	}

	/** The gate marker's `schema` is 3 or later (GATE_RULES_SCHEMA of northernaut-pi c189c06: rule ids and the gate log, phases 2a and 2b); exactly one marker, and a field it does not know is ignored. */
	get gateWritesLog(): boolean {
		const d = this.gate.length === 1 ? this.gate[0] : undefined;
		return isObject(d) && !("error" in d) && typeof d.schema === "number" && d.schema >= GATE_LOG_SCHEMA;
	}

	/** The one gate marker's details (undefined with none or several). */
	get gateDetails(): unknown {
		return this.gate.length === 1 ? this.gate[0] : undefined;
	}

	/** Why the run must not go on (or be taken as done), or undefined. Every reason says what to change. */
	problem(expect: MarkerExpect): string | undefined {
		return (expect.sandbox ? this.sandboxProblem(!!expect.noBash) : undefined) ?? this.gateProblem(expect.restricting, expect.rules);
	}

	private sandboxProblem(noBash: boolean): string | undefined {
		const n = this.sandbox.length;
		if (n === 0) return "crew refuses this step: Pi sent no sandbox marker before the first assistant message, so crew cannot see that bash runs in the container (an older northernaut-pi, or the sandbox-bash extension did not load)";
		if (n > 1) return `crew refuses this step: Pi sent ${n} sandbox markers and crew needs exactly one (another extension may be sending one)`;
		const d = this.sandbox[0];
		if (noBash) return isObject(d) && d.active !== true && d.reason === NO_BASH_REASON ? undefined : `crew refuses this step: it has no bash tool, so the sandbox marker must say ${NO_BASH_REASON}${isObject(d) && d.reason !== undefined ? ` (it says: ${said(d.reason)})` : ""}`;
		if (isObject(d) && d.active === true) return undefined;
		const why = isObject(d) && d.reason !== undefined ? `: ${said(d.reason)}` : "";
		return `crew refuses this step: the sandbox marker says bash is not the container's${why}`;
	}

	private gateProblem(restricting: Readonly<Record<string, number>>, rules?: RulesSent): string | undefined {
		const names = Object.keys(restricting);
		if (!names.length) return undefined;
		const n = this.gate.length;
		if (n > 1) return `crew refuses this step: Pi sent ${n} gate markers and crew reads exactly one`;
		const d = this.gate[0];
		const vars = isObject(d) && !("error" in d) && isObject(d.vars) ? d.vars : undefined;
		const why = n === 0 ? "it sent no gate marker before the first assistant message" : isObject(d) && "error" in d ? `its gate marker failed: ${said(d.error)}` : undefined;
		for (const name of names) {
			if (name === COMMAND_RULES_VAR) {
				const bad = why ?? (rules ? rulesProblem(d, rules) : "crew did not say what it sent");
				const listed = rules?.allow ? ` ${rules.allow} of them ${rules.allow === 1 ? "is" : "are"} your allowed commands, sent as rows because gateList is on: turn gateList off in Settings, Rules to run with this gate.` : "";
				if (bad) return `crew refuses this step: the installed gate does not report ${name} (crew sent ${restricting[name]} ${restricting[name] === 1 ? "row" : "rows"}; ${bad}). Update northernaut-pi.${listed}`;
				continue;
			}
			const got = vars?.[name];
			const echoed = isObject(got) && got.set === true && got.sent === restricting[name] && got.accepted === restricting[name];
			if (!echoed) return `crew refuses this step: the installed gate does not report ${name} (crew sent ${restricting[name]} ${restricting[name] === 1 ? "entry" : "entries"}${why ? `; ${why}` : isObject(got) ? `; it echoed ${said(JSON.stringify(got))}` : ""}). Update northernaut-pi.`;
		}
		return undefined;
	}
}

const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);

/** Why the gate marker `d` does not show that the gate read what crew sent in CREW_COMMAND_RULES, or undefined: `rules` ok, schema 3 or later, and each count crew sent echoed (`off`: accepted plus ignored; `outside`: live plus `rowsIgnored`). */
function rulesProblem(d: unknown, sent: RulesSent): string | undefined {
	if (!isObject(d) || "error" in d) return undefined; // the caller names a missing or failed marker
	if (d.rules !== "ok") return `its marker says rules ${said(d.rules)}${d.why ? ` (${said(d.why)})` : ""}`;
	if (typeof d.schema !== "number" || d.schema < COMMAND_RULES_SCHEMA) return `its marker has schema ${said(d.schema)}, below ${COMMAND_RULES_SCHEMA}`;
	const rows = isObject(d.rows) ? d.rows : undefined;
	if (sent.rows && (num(rows?.block) !== sent.block || num(rows?.ask) !== sent.ask || num(rows?.allow) !== sent.allow)) return `it echoed rows ${said(JSON.stringify(d.rows))}, crew sent block ${sent.block}, ask ${sent.ask}, allow ${sent.allow}`;
	const dead = ignoredRows(d, sent);
	if (dead === undefined) return `its rowsIgnored ${said(JSON.stringify(d.rowsIgnored))} names a row that is no outside allow row crew sent`;
	if (sent.outside && (num(d.outside) === undefined || num(d.outside)! + dead.length !== sent.outside)) return `it echoed ${said(d.outside)} outside rows (${dead.length} ignored), crew sent ${sent.outside}`;
	const ignored = Array.isArray(d.offIgnored) ? d.offIgnored.length : NaN;
	if (sent.off !== undefined && (num(d.off) === undefined || num(d.off)! + ignored !== sent.off)) return `it echoed ${said(d.off)} off ids (${said(ignored)} ignored), crew sent ${sent.off}`;
	return undefined;
}

/**
 * The marker's `rowsIgnored` (northernaut-pi 8db78da): the outside rows that are dead at the gate, which `outside` no longer counts. Only an allow row
 * crew sent may be there, each once (a dead allow row only refuses more); anything else is undefined, and the step is refused. A gate without the field ignores none.
 */
export function ignoredRows(d: unknown, sent: Pick<RulesSent, "outsideAllow">): string[] | undefined {
	const list = isObject(d) ? d.rowsIgnored : undefined;
	if (list === undefined || list === null) return [];
	const mine = new Set(sent.outsideAllow ?? []);
	return Array.isArray(list) && new Set(list).size === list.length && list.every((id) => typeof id === "string" && mine.has(id)) ? (list as string[]) : undefined;
}

/**
 * A `list` or `run` the gate did not echo as sent, or a `list: 1` it read and does not act on: `listLive` is not true (northernaut-pi 8db78da), with the marker's `path` as the reason
 * (a `PATH` entry in the project, `CDPATH`, `BASH_ENV`...); a gate before 8db78da has no `listLive`, and one that sent no marker read nothing. It only asks more, so the step runs and this is said.
 */
export function listRunNote(d: unknown, sent: RulesSent): string | undefined {
	const whole = (why: string) => `crew: gateList is on, but the gate judges a compound command as a whole in this step (${why}); the step ran: it only asks more.`;
	if (!isObject(d) || "error" in d || d.rules !== "ok") return sent.list === 1 ? whole("the installed gate sent no marker that read it: update northernaut-pi") : undefined;
	const off = (["list", "run"] as const).filter((k) => sent[k] !== undefined && d[k] !== sent[k]);
	if (off.length) return `crew: the gate did not echo ${off.join(" and ")} as sent (${off.map((k) => `${k} ${said(d[k])}, sent ${sent[k]}`).join("; ")}); the step ran: it only asks more.`;
	return sent.list === 1 && d.listLive !== true ? whole(typeof d.path === "string" && d.path ? said(d.path) : "the installed gate has no part-by-part judgement: update northernaut-pi") : undefined;
}

/** The allow-list classes crew knows by name (northernaut-pi ADR 0008 decision 1): reads, formatters, programs that run project code. */
const LIST_CLASS_NAMES: readonly string[] = ["R", "T", "X"];
/** The first GATE_RULES_SCHEMA with class X (northernaut-pi 90e935a, ADR 0008 phase 3c): its marker names X only when X applies in the step. */
const X_SCHEMA = 5;
/** Said when crew sent `run: 1` and the gate did not list class X: the gate checks these itself (ADR 0008 decision 4.5, #273) and does not say which one failed. */
export const NO_CLASS_X = "; the repo's scripts and test runners (class X) are not listed in this step: the gate lists them on this machine only when the step's environment holds no secret by name and no git login, and Pi's settings hold no shellCommandPrefix and no shellPath other than bash; in a sandbox only through sandbox-bash";

/**
 * With `list: 1` sent and in force (`listLive`): what a part of a command may be in this step. Not a warning: the job page says it.
 * The classes are the marker's `listClasses`, each known letter once, and only from a gate of schema 4 or later (northernaut-pi e9a7596); any other gate has no allow list, and that is said.
 * `listLeft`: 0 when every allow-list row is turned off (`BuiltRules.listLeft`); no listed program is named then.
 * With `run: 1` sent to a gate of schema 5 or later that names no X, `NO_CLASS_X` says why the repo's scripts and test runners still go to Jev.
 */
export function listLiveNote(d: unknown, sent: RulesSent, listLeft?: number): string | undefined {
	if (sent.list !== 1 || !isObject(d) || "error" in d || d.rules !== "ok" || d.list !== 1 || d.listLive !== true) return undefined;
	const has = typeof d.schema === "number" && d.schema >= LIST_SCHEMA && Array.isArray(d.listClasses);
	const classes = has ? LIST_CLASS_NAMES.filter((c) => (d.listClasses as unknown[]).includes(c)) : [];
	const may = [
		"read-only",
		...(classes.length && listLeft !== 0 ? [`listed ${classes.join("/")} programs${sent.listOff ? " (rows you turned off excluded)" : ""}`] : []),
		...(sent.allow ? ["your exact allowed commands"] : []),
	];
	const noX = sent.run === 1 && has && (d.schema as number) >= X_SCHEMA && !classes.includes("X") && listLeft !== 0;
	return `gateList: the gate judged each command of this step per part: ${may.join(", ")}${classes.length ? "" : " (the installed gate has no allow list: update northernaut-pi)"}${noX ? NO_CLASS_X : ""}`;
}

const warned = new Set<string>();
/**
 * One line on stderr, once per process for each `key` (by default the text). `more`: text to add at the end, built only when the line is
 * written (#339: it runs git), never for a key said before.
 */
export function warnOnce(text: string, key = text, more?: () => string): void {
	if (warned.has(key)) return;
	warned.add(key);
	const end = more?.();
	console.error(end ? `${text} ${end}` : text);
}

/**
 * An older gate sends no gate marker: said once for each job (`job`: its id; a long-lived panel or board runs many, #309); the step runs, as no variable crew sends can loosen it.
 * `where`: which Pi and gate the step used (`gateWhere`, #339), built only when the line is written.
 */
export const warnNoGateMarker = (job: string, where?: () => string): void => warnOnce("crew: Pi sent no northernaut.gate marker (an older northernaut-pi); steps run. Update northernaut-pi.", `no-gate-marker ${job}`, where);
