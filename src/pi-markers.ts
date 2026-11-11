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
 * shortcut: CREW_COMMAND_RULES (rows, exposes, runsCode) joins when crew 2b sends it; the gate marker carries schema 3 and its new fields (list, run, listLive, exposes, runsCode, rows, outside, off), which crew ignores in 2a.
 */
export const RESTRICTING_VARS: readonly string[] = [];
/**
 * Sent variables whose loss only makes a gate ask more (ADR 0008 decision 6, item 4): a missing or silent gate marker is warned about and the step runs.
 * CREW_TIER2_EXCLUDE removes built-in entries, so a gate that drops it is stricter, never looser.
 */
export const ADVISORY_VARS: readonly string[] = ["CREW_TIER2_EXCLUDE"];

/** What a step needs from the markers: a sandbox marker (the step runs in a container) and, for each restricting variable crew sent, how many entries it held. */
export interface MarkerExpect {
	sandbox: boolean;
	/** The sandboxed step has no bash in `--tools`: Pi reports `no-bash-tool` (bash cannot run at all, which is safe) instead of an active sandbox. */
	noBash?: boolean;
	restricting: Readonly<Record<string, number>>;
}

/** The restricting variables in a step's environment, with their entry counts (a value crew itself built is a JSON list). */
export function restrictingSent(env: NodeJS.ProcessEnv, vars: readonly string[] = RESTRICTING_VARS): Record<string, number> {
	return Object.fromEntries(vars.filter((v) => env[v] !== undefined).map((v) => [v, (JSON.parse(env[v]!) as unknown[]).length]));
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

	add(customType: unknown, details: unknown): void {
		if (customType === SANDBOX_MARKER) this.sandbox.push(details);
		else if (customType === GATE_MARKER) this.gate.push(details);
	}

	/** The gate marker's `schema` is 3 or later (GATE_RULES_SCHEMA of northernaut-pi c189c06: rule ids and the gate log, phases 2a and 2b); exactly one marker, and a field it does not know is ignored. */
	get gateWritesLog(): boolean {
		const d = this.gate.length === 1 ? this.gate[0] : undefined;
		return isObject(d) && !("error" in d) && typeof d.schema === "number" && d.schema >= GATE_LOG_SCHEMA;
	}

	/** Why the run must not go on (or be taken as done), or undefined. Every reason says what to change. */
	problem(expect: MarkerExpect): string | undefined {
		return (expect.sandbox ? this.sandboxProblem(!!expect.noBash) : undefined) ?? this.gateProblem(expect.restricting);
	}

	private sandboxProblem(noBash: boolean): string | undefined {
		const n = this.sandbox.length;
		if (n === 0) return "crew refuses this step: Pi sent no sandbox marker before the first tool call, so crew cannot see that bash runs in the container (an older northernaut-pi, or the sandbox-bash extension did not load)";
		if (n > 1) return `crew refuses this step: Pi sent ${n} sandbox markers and crew needs exactly one (another extension may be sending one)`;
		const d = this.sandbox[0];
		if (noBash) return isObject(d) && d.active !== true && d.reason === NO_BASH_REASON ? undefined : `crew refuses this step: it has no bash tool, so the sandbox marker must say ${NO_BASH_REASON}${isObject(d) && d.reason !== undefined ? ` (it says: ${said(d.reason)})` : ""}`;
		if (isObject(d) && d.active === true) return undefined;
		const why = isObject(d) && d.reason !== undefined ? `: ${said(d.reason)}` : "";
		return `crew refuses this step: the sandbox marker says bash is not the container's${why}`;
	}

	private gateProblem(restricting: Readonly<Record<string, number>>): string | undefined {
		const names = Object.keys(restricting);
		if (!names.length) return undefined;
		const n = this.gate.length;
		if (n > 1) return `crew refuses this step: Pi sent ${n} gate markers and crew reads exactly one`;
		const d = this.gate[0];
		const vars = isObject(d) && !("error" in d) && isObject(d.vars) ? d.vars : undefined;
		const why = n === 0 ? "it sent no gate marker before the first tool call" : isObject(d) && "error" in d ? `its gate marker failed: ${said(d.error)}` : undefined;
		for (const name of names) {
			const got = vars?.[name];
			const echoed = isObject(got) && got.set === true && got.sent === restricting[name] && got.accepted === restricting[name];
			if (!echoed) return `crew refuses this step: the installed gate does not report ${name} (crew sent ${restricting[name]} ${restricting[name] === 1 ? "entry" : "entries"}${why ? `; ${why}` : isObject(got) ? `; it echoed ${said(JSON.stringify(got))}` : ""}). Update northernaut-pi.`;
		}
		return undefined;
	}
}

const warned = new Set<string>();
/** One line on stderr, once per process for each text. */
export function warnOnce(text: string): void {
	if (warned.has(text)) return;
	warned.add(text);
	console.error(text);
}

/** An older gate sends no gate marker: said once for the process; the step runs, as no variable crew sends can loosen it. */
export const warnNoGateMarker = (): void => warnOnce("crew: Pi sent no northernaut.gate marker (an older northernaut-pi); steps run. Update northernaut-pi.");
