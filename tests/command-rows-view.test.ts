import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { GateView } from "../src/gate-view.ts";
import { rulesView, saveChecked } from "../src/panel/rules-save.ts";
import { OFF_RISK, ruleRow, rulesSection, rulesUpdate, rowLines, rowsOfLines } from "../src/panel/ui/rules.js";
import { checkSettings, readSettings } from "../src/settings.ts";
import * as gate from "./fixtures/gate-rules.ts";
import { fakePiRepo } from "./fake-job.ts";
import { tempDir } from "./helpers/temp.ts";

/** The Rules view and its save read the installed gate (northernaut-pi ADR 0008 phase 2b), here the pinned fixture. */
const home = (settings: object) => {
	const dir = tempDir("crew-rows-home-");
	writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
	return dir;
};

describe("the Rules view and its save, from the installed gate (ADR 0008 phase 2b)", () => {
	const view = (settings: object, gateOver: Partial<GateView> = {}, folder?: string) => rulesView(checkSettings(settings), folder, { schema: gate.GATE_RULES_SCHEMA, rows: gate.GATE_ROWS, readOnly: (c) => gate.isReadOnly(c, tmpdir(), true), ...gateOver });
	const byId = (v: ReturnType<typeof view>, id: string) => v.rows.find((r) => r.id === id);

	test("built-in rows come from GATE_ROWS: can turn off only when the gate says locked: false and no folder is deleted", () => {
		const v = view({});
		assert.equal(byId(v, "danger:git-reset-hard")?.canTurnOff, true);
		assert.equal(byId(v, "danger:git-reset-hard")?.locked, undefined);
		for (const id of ["danger:sudo", "outbound:publish", "credential", "tier2:pi"]) assert.ok(byId(v, id)?.locked && !byId(v, id)?.canTurnOff, id);
		for (const id of ["danger:rm-rf", "danger:git-rm", "danger:find-delete", "danger:xargs-rm", "danger:rmdir-s", "danger:remove-item", "danger:git-clean"]) assert.match(byId(v, id)?.locked ?? "", /deletes folders or untracked files: crew keeps it on/, id); // git clean too (#313)
		assert.equal(byId(v, "danger:git-branch-d")?.reason, gate.GATE_ROWS.find((r) => r.id === "danger:git-branch-d")?.reason);
		assert.equal(byId(view({ turnedOff: ["danger:git-branch-d"] }), "danger:git-branch-d")?.off, true);
	});

	test("owner rows show their kind; a block row says what it does not stop; an ask row for a read-only command never fires", () => {
		const v = view({ commandRows: [{ id: "b", do: "block", cmd: "terraform apply" }, { id: "a", do: "ask", cmd: "git status" }, { id: "a2", do: "ask", cmd: "make deploy*" }], outsideRows: [{ id: "o", path: "/Applications", do: "allow" }] });
		const b = byId(v, "row:all folders:b");
		assert.deepEqual([b?.kind, b?.action, b?.pattern, b?.note], ["block", "refuse", "terraform apply", "stops the command when it is typed; it does not stop code the worker writes and then runs"]);
		assert.equal(byId(v, "row:all folders:a")?.neverFires, true);
		assert.equal(byId(v, "row:all folders:a2")?.neverFires, undefined);
		assert.deepEqual([byId(v, "row:all folders:o")?.kind, byId(v, "row:all folders:o")?.action], ["outside", "allow"]);
		assert.equal(b?.inactive, undefined);
		assert.deepEqual(v.gate, { schema: gate.GATE_RULES_SCHEMA, reads: true });
	});

	test("with a gate of schema below 3, or one whose rules did not load, owner rows are inactive, never active", () => {
		const rows = { commandRows: [{ id: "b", do: "block", cmd: "terraform apply" }], outsideRows: [{ id: "o", path: "/x", do: "ask" }] };
		const old = view(rows, { schema: 2 });
		assert.match(byId(old, "row:all folders:b")?.inactive ?? "", /schema 2.*does not read command rows/);
		assert.match(byId(old, "row:all folders:o")?.inactive ?? "", /does not read command rows/);
		const lost = view(rows, { schema: 0, rows: [], problem: "gate rules x not found" });
		assert.match(byId(lost, "row:all folders:b")?.inactive ?? "", /could not be read \(gate rules x not found\)/);
		assert.equal(byId(lost, "danger:git-reset-hard")?.canTurnOff, undefined, "with no gate rows, the pinned list shows, all locked");
		assert.ok(byId(lost, "dangerous:0")?.locked);
		assert.equal(lost.gate.reads, false);
		assert.equal(rulesView(checkSettings(rows), undefined, undefined).rows.find((r) => r.id === "row:all folders:b")?.inactive?.includes("unknown"), true);
	});

	test("the form's lines are the rows, and back", () => {
		const rows = [{ id: "b", do: "block", cmd: "terraform apply", note: "ask the team | not me" }, { id: "a", do: "ask", cmd: "make *" }];
		assert.equal(rowLines(rows, false), "b | block | terraform apply | ask the team | not me\na | ask | make *");
		assert.deepEqual(rowsOfLines(rowLines(rows, false), false), rows);
		assert.deepEqual(rowsOfLines("o | allow | /Applications | x\n", true), [{ id: "o", do: "allow", path: "/Applications", note: "x" }]);
		assert.deepEqual(rowsOfLines("only-an-id", false), [{ id: "only-an-id", do: "", cmd: "" }], "the server names the problem");
		const same = { approvals: "ask", approvalsInitial: "ask", ticked: [], patterns: "", initialAsk: [], allowed: "", initialAllowed: [] };
		assert.deepEqual(rulesUpdate({ ...same, commandRows: rowLines(rows, false), initialCommandRows: rows, outsideRows: "", initialOutsideRows: [], turnedOff: [], initialOff: [] }), {});
		assert.deepEqual(rulesUpdate({ ...same, commandRows: "", initialCommandRows: rows, turnedOff: ["danger:git-branch-d"], initialOff: [] }), { commandRows: [], turnedOff: ["danger:git-branch-d"] });
	});

	test("the section shows the rows' textareas and the inactive warning only when the gate does not read rows", () => {
		const html = rulesSection(view({ commandRows: [{ id: "b", do: "block", cmd: "x y" }] }), "");
		assert.match(html, /<textarea id="s-command-rows"[^>]*>b \| block \| x y<\/textarea>/);
		assert.match(html, /id="s-rows-risk" role="status" hidden/);
		assert.match(html, /data-off-id="danger:git-branch-d"/);
		assert.doesNotMatch(html, /data-off-id="danger:sudo"/);
		assert.match(html, /stops the command when it is typed; it does not stop code the worker writes and then runs/);
		assert.match(rulesSection(view({}, { schema: 2 }), ""), /id="s-rows-risk" role="status" >/);
		assert.match(ruleRow({ id: "r", source: "yours", action: "ask", pattern: "git status", reason: "", neverFires: true }), /Never fires/);
		assert.match(ruleRow({ id: "r", source: "yours", action: "refuse", pattern: "x", reason: "", inactive: "old gate" }), /Inactive.*old gate/);
	});

	test("the folder view shows what is in force: a global row replaced by a folder row is replaced, a global-off built-in row is off and cannot be toggled", () => {
		const settings = {
			commandRows: [{ id: "same", do: "block", cmd: "terraform apply" }, { id: "kept", do: "ask", cmd: "make deploy" }],
			outsideRows: [{ id: "o", path: "/Applications", do: "allow" }],
			turnedOff: ["danger:git-branch-d", "danger:git-reset-hard"],
			repos: { "/proj": { commandRows: [{ id: "same", do: "ask", cmd: "terraform plan" }], outsideRows: [{ id: "o", path: "/opt", do: "ask" }], turnedOff: ["danger:git-reset-hard"] } },
		};
		const f = view(settings, {}, "/proj");
		assert.match(byId(f, "row:all folders:same")?.replaced ?? "", /replaces it here/);
		assert.match(byId(f, "row:all folders:o")?.replaced ?? "", /replaces it here/);
		assert.equal(byId(f, "row:all folders:kept")?.replaced, undefined);
		assert.equal(byId(f, "row:this folder:same")?.replaced, undefined);
		const clean = byId(f, "danger:git-branch-d");
		assert.deepEqual([clean?.off, clean?.inherited, clean?.canTurnOff], [true, true, undefined]);
		assert.deepEqual([byId(f, "danger:git-reset-hard")?.off, byId(f, "danger:git-reset-hard")?.inherited, byId(f, "danger:git-reset-hard")?.canTurnOff], [true, undefined, true], "off in this folder too: its own checkbox stays");
		const all = view(settings);
		assert.equal(byId(all, "row:all folders:same")?.replaced, undefined, "the All folders view has nothing to replace it");
		assert.deepEqual([byId(all, "danger:git-branch-d")?.inherited, byId(all, "danger:git-branch-d")?.canTurnOff], [undefined, true]);
		assert.match(ruleRow(clean as never), /Turned off for all folders/);
		assert.doesNotMatch(ruleRow(clean as never), /data-off-id/);
		assert.match(ruleRow(byId(f, "row:all folders:same") as never), /Replaced/);
	});

	test("Save never drops saved turned-off ids that have no checkbox: the gate's rules did not load", () => {
		const base = { approvals: "ask", approvalsInitial: "ask", ticked: [], patterns: "", initialAsk: [], allowed: "", initialAllowed: [] };
		const lost = view({ turnedOff: ["danger:git-branch-d"] }, { schema: 0, rows: [], problem: "gate rules x not found" });
		assert.equal(lost.rows.some((r) => r.canTurnOff), false);
		assert.match(rulesSection(lost as never, ""), /id="s-off-kept" role="status" >the installed gate&#39;s rules could not be read; turned-off rows kept as they are/);
		assert.deepEqual(rulesUpdate({ ...base, turnedOff: [], initialOff: ["danger:git-branch-d"], offBoxes: [] }), {}, "nothing sent: saved ids stay");
		assert.deepEqual(rulesUpdate({ ...base, turnedOff: ["danger:git-branch-d"], initialOff: ["danger:git-branch-d", "x:gone"], offBoxes: ["danger:git-branch-d"] }), {}, "an unchanged box with a kept id sends nothing")
		assert.deepEqual(rulesUpdate({ ...base, turnedOff: ["danger:git-reset-hard"], initialOff: ["danger:git-branch-d"], offBoxes: ["danger:git-reset-hard", "danger:git-branch-d"] }), { turnedOff: ["danger:git-reset-hard"] }, "a box that is there and unchecked turns the row on");
		assert.deepEqual(rulesUpdate({ ...base, turnedOff: ["danger:git-reset-hard"], initialOff: ["danger:git-branch-d"], offBoxes: ["danger:git-reset-hard"] }).turnedOff?.sort(), ["danger:git-branch-d", "danger:git-reset-hard"], "one with no box is kept beside a new one");
		const live = view({ turnedOff: ["danger:git-branch-d"] });
		assert.match(rulesSection(live as never, ""), /id="s-off-kept" role="status" hidden/);
		// #278 proposal item 5: the risk of turning a row off is on the page wherever a row can be turned off, and nowhere else.
		assert.equal(OFF_RISK, "A built-in row you turn off no longer stops its command (for example git reset --hard): the command then runs when it is one of your allowed commands or Jev rates it safe.");
		assert.ok(rulesSection(live as never, "").includes(`<p class="note warn" id="s-off-risk" >${OFF_RISK}</p>`));
		assert.match(rulesSection(lost as never, ""), /id="s-off-risk" hidden>/);
	});

	test("a save is read by the gate's own parser first: an unreadable row, a locked or unknown off id saves nothing", async (t) => {
		const was = process.env.CREW_PI_REPO;
		process.env.CREW_PI_REPO = fakePiRepo();
		t.after(() => (was === undefined ? delete process.env.CREW_PI_REPO : (process.env.CREW_PI_REPO = was)));
		const dir = home({});
		const before = readSettings(dir);
		const save = (body: Record<string, unknown>) => saveChecked(dir, before, body);
		await assert.rejects(save({ commandRows: [{ id: "x", do: "block", cmd: "a | b" }] }), /command rows: rows\[0\]: cmd is over 160 characters, not printable ASCII, or holds a shell operator/);
		await assert.rejects(save({ outsideRows: [{ id: "h", path: "/", do: "allow" }] }), /command rows: .*allow path may not reach/);
		await assert.rejects(save({ turnedOff: ["danger:sudo"] }), /not a built-in row the installed gate lets you turn off/);
		await assert.rejects(save({ turnedOff: ["danger:rm-rf"] }), /deletes folders or untracked files: crew keeps it on, it cannot be turned off/);
		assert.deepEqual(readSettings(dir), {}, "nothing was written");
		const saved = await save({ commandRows: [{ id: "x", do: "ask", cmd: "make deploy*" }], outsideRows: [{ id: "o", path: "/Applications", do: "allow" }], turnedOff: ["danger:git-branch-d"] });
		assert.equal(saved.commandRows?.length, 1);
		assert.deepEqual(readSettings(dir).turnedOff, ["danger:git-branch-d"]);
		const cleared = await saveChecked(dir, readSettings(dir), { commandRows: [], outsideRows: [], turnedOff: [] });
		assert.deepEqual(cleared.commandRows, undefined);
		assert.deepEqual(readSettings(dir), {});
	});
});
