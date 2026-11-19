// The "Rules" section of Settings (#273, #278, ADR 0029): the rules crew and the permission gate use, each with its source, the pattern as
// written and a reason, and the owner's own: allowed commands and the list mode. Pure markup and reads: no DOM access, the tests import it.
import { esc } from "./render.js";

/** What each `askOnly` name stands for, in the words a person reads. */
export const ASK_NAMES = {
	tier2: "a Tier 2 path changed",
	"crew-always": "a file that changes how crew or your tools run",
	deleted: "a tracked file deleted, outside the plan",
	secrets: "a file that looks like a secret",
};

/** The risk the owner reads next to the allowed commands: the same words in the confirm and the page, and a test keeps them. */
export const ALLOWED_RISK = "Allowed commands run on this machine without asking.";
/** The risk the owner reads at the compound-commands switch (`gateList`, ADR 0008 phase 3); a test keeps the words. */
export const GATE_LIST_RISK = "Compound commands whose every part is read-only or on the gate's allow list run without asking.";
/** The group of the gate's allow-list rows (`kind: "list"`, northernaut-pi e9a7596) in The rules in force, and what turning one off does; a test keeps the words. */
export const LIST_GROUP = "Allow list (with compound commands per part)";
export const LIST_OFF = "Allow list: in force only with gateList on. A program on it runs as a part of a command without asking, with the options the gate knows. A row you turn off goes to Jev again, or is asked about.";
/** With it: what a part may also be, and where it then runs. */
export const GATE_LIST_ALSO = "A part may also be one of your exact allowed commands, which then runs in each project folder a cd leads to (cd ./sub && make test).";
/** Shown at the switch when the installed gate does not read crew's command rules: with allowed commands a step would stop. */
export const GATE_LIST_OLD = "The installed gate does not read crew's command rules (they need northernaut-pi c189c06 or later, and part-by-part judgement 8db78da, its allow list e9a7596): with gateList on, a step that has allowed commands stops, and any other step runs as with it off.";
export const LIST_RISK = "In list mode a person is asked only for the entries below. Everything else runs, or, when crew's gate cannot check it, is refused with no one asked. Hard refusals never change. The plan, the push and the merge still follow the switches above.";

const SOURCE = { "built-in": "Built-in", gate: "Gate", yours: "Yours" };
const ACTION = { ask: "Asks you", refuse: "Refused", allow: "Allowed" };

/** Said when saved turned-off rows have no checkbox because the gate's rules did not load: Save sends them back unchanged. */
export const OFF_KEPT = "the installed gate's rules could not be read; turned-off rows kept as they are";

/** The risk of turning a built-in gate row off (#278, ADR 0008 decision 4.4), shown where a row has the checkbox; a test keeps the words. */
export const OFF_RISK = "A built-in row you turn off no longer stops its command (for example git reset --hard): the command then runs when it is one of your allowed commands or Jev rates it safe.";

/** The line under an owner's block row, in the words of ADR 0008 decision 4. */
export const BLOCK_NOTE = "stops the command when it is typed; it does not stop code the worker writes and then runs";

/** The chips a row may carry besides its source and action: its kind, not in force, never fires, can be turned off, replaced by a folder row, turned off (here or for all folders). */
const chips = (row) => [
	row.kind && row.source === "yours" ? `<span class="chip">${esc(row.kind)}</span>` : "",
	row.inactive ? `<span class="chip attention" title="${esc(row.inactive)}">Inactive</span> <span class="muted">${esc(row.inactive)}</span>` : "",
	row.neverFires ? `<span class="chip attention" title="The command is plainly read-only, so the gate allows it before it reaches an ask row">Never fires</span>` : "",
	row.canTurnOff ? `<label class="check"><input type="checkbox" data-off-id="${esc(row.id)}" ${row.off ? "checked" : ""}> <span class="chip">Can turn off</span></label>` : "",
	row.replaced ? `<span class="chip attention" title="${esc(row.replaced)}">Replaced</span> <span class="muted">${esc(row.replaced)}</span>` : "",
	row.inherited ? `<span class="chip attention">Turned off for all folders</span> <span class="muted">change it under All folders</span>` : row.off ? `<span class="chip attention">Off</span>` : "",
	row.note ? `<span class="muted">${esc(row.note)}</span>` : "",
].filter(Boolean).join(" ");

/** One row: its source, the pattern as written, the reason, what happens, and, when locked, why it cannot change here. */
export function ruleRow(row) {
	const reason = row.reason;
	const lock = row.locked ? ` <span class="chip" title="${esc(row.locked)}">Locked</span> <span class="muted">${esc(row.locked)}</span>` : "";
	const scope = row.scope ? ` <span class="chip">${esc(row.scope)}</span>` : "";
	return `<li data-rule="${esc(row.id)}"><span class="chip">${esc(SOURCE[row.source] ?? row.source)}</span>${scope} <code>${esc(row.pattern)}</code> <span class="chip${row.action === "refuse" ? " attention" : ""}">${esc(ACTION[row.action] ?? row.action)}</span>${reason ? ` <span class="muted">${esc(reason)}</span>` : ""}${chips(row) ? ` ${chips(row)}` : ""}${lock}</li>`;
}

/** The rows as the form's lines: `id | block | command | note` for command rows, `id | allow | path | note` for outside rows. A note is left out when there is none. */
export const rowLines = (rows, outside) => (rows ?? []).map((r) => [r.id, r.do, outside ? r.path : r.cmd, ...(r.note ? [r.note] : [])].join(" | ")).join("\n");

/** The form's lines as rows; a line with too few fields keeps what it has, and the server names the problem. */
export const rowsOfLines = (text, outside) => linesOf(text).map((line) => {
	const [id = "", kind = "", target = "", ...note] = line.split(" | ").map((f) => f.trim());
	return { id, do: kind, [outside ? "path" : "cmd"]: target, ...(note.length ? { note: note.join(" | ") } : {}) };
});

/** The `askOnly` list as the form shows it: the ticked names, and the command patterns one to a line. */
export const askParts = (askOnly, names) => ({ ticked: askOnly.filter((e) => names.includes(e)), patterns: askOnly.filter((e) => !names.includes(e)) });

/** The lines of a textarea as entries: trimmed, blank lines and repeats left out. */
export const linesOf = (text) => [...new Set(text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))];

/**
 * Who is asked (ADR 0029, ADR 0033): the list mode, the stop rows it keeps and the commands it asks for, on the Approvals and merge page
 * under the skip switches, which decide the plan, the push and the merge in both modes. `rules` and `scope` as `rulesSection`.
 */
export function askSection(rules, scope) {
	const { ticked, patterns } = askParts(rules.askOnly, rules.names);
	return `<h3 id="s-rules-title">Who is asked</h3>
		<div class="setting col"><label for="s-approvals">Who is asked</label>
			<select id="s-approvals" class="field" aria-describedby="s-approvals-help s-approvals-warn" data-initial="${esc(rules.approvals)}"><option value="ask" ${rules.approvals === "ask" ? "selected" : ""}>Ask me as usual (default)</option><option value="list" ${rules.approvals === "list" ? "selected" : ""}>Ask me only for the entries below</option></select>
			<p id="s-approvals-help" class="muted">${scope ? "This folder's own value." : "For all folders."} A job started from New job can choose its own.</p>
			<p class="note warn" id="s-approvals-warn" role="status" ${rules.approvals === "list" ? "" : "hidden"}>${esc(LIST_RISK)}</p></div>
		<fieldset class="choice"><legend>In list mode, stop for</legend>${rules.names.map((n) => `<label class="check"><input type="checkbox" id="s-ask-${esc(n)}" data-ask-name="${esc(n)}" ${ticked.includes(n) ? "checked" : ""}> <code>${esc(n)}</code> <span class="muted">${esc(ASK_NAMES[n] ?? "")}</span></label>`).join("")}</fieldset>
		<label for="s-ask-patterns">Commands you want to be asked for</label>
		<textarea id="s-ask-patterns" class="field mono" rows="3" data-initial="${esc(JSON.stringify(rules.askOnly))}" autocapitalize="off" autocorrect="off" spellcheck="false" aria-describedby="s-ask-help">${esc(patterns.join("\n"))}</textarea>
		<p id="s-ask-help" class="muted">One per line: a whole command, or a start with <code>*</code> at the end, for example <code>git push --force*</code> or <code>terraform apply*</code>. Used only in list mode, and only for commands the gate would otherwise refuse.</p>`;
}

/**
 * The Rules section for the scope on screen. `rules`: what GET /api/settings answers (`rulesView`); `scope`: "" or the folder. The rows
 * of the built-in and gate lists sit in closed groups, the owner's own rows first.
 */
export function rulesSection(rules, scope) {
	const isList = (r) => r.source === "gate" && r.kind === "list";
	const by = (source) => rules.rows.filter((r) => r.source === source && !isList(r));
	const listed = rules.rows.filter(isList);
	const group = (title, rows, open = false) => `<details class="more"${open ? " open" : ""}><summary>${esc(title)} (${rows.length})</summary><ul class="risk-list" aria-label="${esc(title)}">${rows.map(ruleRow).join("")}</ul></details>`;
	return `<h3>Allowed commands</h3>
		<p class="note warn" id="s-allowed-risk">${esc(ALLOWED_RISK)}</p>
		<label for="s-allowed">${scope ? "For this folder (the entries for all folders apply here too)" : "For all folders"}</label>
		<textarea id="s-allowed" class="field mono" rows="4" data-initial="${esc(JSON.stringify(rules.allowedCommands))}" autocapitalize="off" autocorrect="off" spellcheck="false" aria-describedby="s-allowed-help">${esc(rules.allowedCommands.join("\n"))}</textarea>
		<p id="s-allowed-help" class="muted">One per line: an exact command (<code>docker context ls</code>), which runs as a grant does, or a start with <code>*</code> at the end (<code>flutter test *</code>), which also takes plain words after it, in a sandbox with no network only. A start on a program that runs repo code or other programs is refused: a package manager or runner (<code>npm</code>, <code>npx</code>, <code>yarn</code>, <code>uv</code>, <code>go</code>, <code>cargo</code>, <code>make</code>, <code>gradle</code>), an interpreter or a shell (<code>node</code>, <code>python</code>, <code>java</code>, <code>bash</code>, <code>pwsh</code>), <code>env</code>, <code>xargs</code>, <code>docker</code>, <code>git</code> before its subcommand, or a path; write such a command out in full. Crew refuses, when you save, a variable, <code>$(</code> or a backtick, <code>-c</code> or <code>eval</code>, <code>sudo</code>, a pipe, <code>;</code> or <code>&amp;&amp;</code>, a command that sends work outside, reads a secret or acts for a person. A command you want to be asked for (Approvals and merge, Who is asked) is never allowed here.</p>
		<h3>Compound commands</h3>
		<p class="note warn" id="s-gate-list-risk">${esc(GATE_LIST_RISK)} ${esc(GATE_LIST_ALSO)}</p>
		<p class="note warn" id="s-gate-list-old" role="status" ${rules.gate?.reads === false ? "" : "hidden"}>${esc(GATE_LIST_OLD)}</p>
		<div class="setting"><div class="grow"><label for="s-gate-list">Judge a compound command part by part (<code>gateList</code>)</label>
			<p class="when-off" id="s-gate-list-off">Off: a command joined with <code>&amp;&amp;</code>, <code>;</code> or <code>|</code> is rated as a whole by Jev, or asked about.</p>
			<p class="when-on" id="s-gate-list-on">On${scope ? " in this folder (its own value, or the one for all folders)" : " for all folders"}: such a command runs when every part is plainly read-only, a <code>cd</code> into a folder of the project, a program on the gate's allow list (the rows under The rules in force), or one of your exact allowed commands. Pi steps only; hard refusals never change.</p></div>
			<input type="checkbox" role="switch" id="s-gate-list" class="switch" aria-describedby="s-gate-list-risk s-gate-list-off s-gate-list-on" data-initial="${rules.gateList ? "1" : "0"}" ${rules.gateList ? "checked" : ""}></div>
		<h3>Command rows</h3>
		<p class="note warn" id="s-rows-risk" role="status" ${rules.gate?.reads === false ? "" : "hidden"}>${esc(rules.gate?.problem ? `The installed gate's rules could not be read (${rules.gate.problem}): these rows are saved but not in force.` : "The installed gate does not read command rows (it needs northernaut-pi c189c06 or later): these rows are saved but not in force, and a step that has them stops.")}</p>
		<label for="s-command-rows">Block or ask for a command</label>
		<textarea id="s-command-rows" class="field mono" rows="3" data-initial="${esc(JSON.stringify(rules.commandRows ?? []))}" autocapitalize="off" autocorrect="off" spellcheck="false" aria-describedby="s-rows-help">${esc(rowLines(rules.commandRows, false))}</textarea>
		<p id="s-rows-help" class="muted">One per line: <code>id | block | command | note</code> (the note is optional), or <code>ask</code> in place of <code>block</code>. The id is letters, digits and <code>. _ : -</code>, at most 64, and not starting with <code>crew.</code>. A command is plain words, at most 160 characters, with no pipe, <code>;</code>, <code>&amp;</code>, redirect, <code>$</code>, backtick or bracket, and one <code>*</code> at the end at most. At most 60 rows. A block row ${esc(BLOCK_NOTE)}. An ask row for a plainly read-only command never fires.</p>
		<label for="s-outside-rows">Places outside the project</label>
		<textarea id="s-outside-rows" class="field mono" rows="3" data-initial="${esc(JSON.stringify(rules.outsideRows ?? []))}" autocapitalize="off" autocorrect="off" spellcheck="false" aria-describedby="s-outside-help">${esc(rowLines(rules.outsideRows, true))}</textarea>
		<p id="s-outside-help" class="muted">One per line: <code>id | allow | /Applications | note</code>, with <code>ask</code> or <code>block</code> in place of <code>allow</code>. A path is absolute, with one <code>*</code> at the end at most; at most 20 rows. An <code>allow</code> row lets a read-only command name that place, and may never cover your home folder, crew's home, Pi's agent folder or a folder above them. The gate's parser checks every row when you save.</p>
		<span id="s-off-initial" hidden data-initial="${esc(JSON.stringify(rules.turnedOff ?? []))}"></span>
		<p class="note warn" id="s-off-kept" role="status" ${(rules.turnedOff ?? []).length && !rules.rows.some((r) => r.canTurnOff) ? "" : "hidden"}>${esc(OFF_KEPT)}</p>
		<h3>The rules in force</h3>
		<p class="muted">Where each comes from: Built-in is crew's, Gate is the permission gate's (locked: the gate enforces it whatever crew sends), Yours is what you set above. Tier 2 paths are not listed here: see All Tier 2 paths under Approvals and merge.</p>
		<p class="note warn" id="s-off-risk" ${rules.rows.some((r) => r.canTurnOff && !isList(r)) ? "" : "hidden"}>${esc(OFF_RISK)}</p>
		${group("Yours", by("yours"), true)}${group("Built-in", by("built-in"))}${group("Gate, locked", by("gate"))}${listed.length ? `<p class="muted" id="s-list-off">${esc(LIST_OFF)}</p>${group(LIST_GROUP, listed)}` : ""}`;
}

/** Shows or hides the warning under Who is asked after the select changes. */
export const approvalsWarning = (value) => ({ hidden: value !== "list" });

/** What Save sends for this section: only what changed, as the other per-folder values are. `read`: the page's controls as plain values. */
export function rulesUpdate({ approvals, approvalsInitial, ticked, patterns, initialAsk, allowed, initialAllowed, commandRows = /** @type {string | undefined} */ (undefined), initialCommandRows = /** @type {unknown[]} */ ([]), outsideRows = /** @type {string | undefined} */ (undefined), initialOutsideRows = /** @type {unknown[]} */ ([]), turnedOff = /** @type {string[] | undefined} */ (undefined), gateList = /** @type {boolean | undefined} */ (undefined), initialGateList = false, initialOff = /** @type {string[]} */ ([]), offBoxes = /** @type {string[] | undefined} */ (undefined) }) {
	const ask = [...ticked, ...linesOf(patterns)];
	// A saved id with no checkbox (the gate's rules did not load) is never dropped: it goes back as it was.
	const kept = turnedOff === undefined ? initialOff : [...new Set([...turnedOff, ...initialOff.filter((id) => offBoxes && !offBoxes.includes(id))])];
	return {
		...(approvals !== approvalsInitial ? { approvals } : {}),
		...(JSON.stringify([...ask].sort()) !== JSON.stringify([...initialAsk].sort()) ? { askOnly: ask } : {}),
		...(JSON.stringify(linesOf(allowed)) !== JSON.stringify(initialAllowed) ? { allowedCommands: linesOf(allowed) } : {}),
		...(commandRows !== undefined && JSON.stringify(rowsOfLines(commandRows, false)) !== JSON.stringify(initialCommandRows) ? { commandRows: rowsOfLines(commandRows, false) } : {}),
		...(outsideRows !== undefined && JSON.stringify(rowsOfLines(outsideRows, true)) !== JSON.stringify(initialOutsideRows) ? { outsideRows: rowsOfLines(outsideRows, true) } : {}),
		...(kept.length !== initialOff.length || kept.some((id) => !initialOff.includes(id)) ? { turnedOff: kept } : {}),
		...(gateList !== undefined && gateList !== initialGateList ? { gateList } : {}),
	};
}
