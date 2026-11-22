import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { CostRank } from "../src/model-picks.ts";
import { backData, backLines, backRule, checkMove, envLines, ladder, ladderLines } from "../src/pick-back.ts";
import { levelOf } from "../src/reasoning.ts";
import type { Step } from "../src/types.ts";

/** #414: a round that came back picks the smallest move that fixes the cause. */

const S = "a/sonnet";
const O = "b/opus";

describe("levelOf", () => {
	test("orders the reasoning levels, and gives none for an entry without one", () => {
		assert.equal(levelOf("a/b:off"), 0);
		assert.equal(levelOf("a/b:max"), 6);
		assert.equal(levelOf("a/b"), undefined);
		assert.equal(levelOf("a/b:turbo"), undefined);
	});
});

describe("ladder", () => {
	test("sonnet:high on a list with sonnet:xhigh and opus:medium: level up and model up", () => {
		assert.deepEqual(ladder(`${S}:high`, [`${S}:xhigh`, `${O}:medium`]), { levelUp: `${S}:xhigh`, modelUp: `${O}:medium` });
	});

	test("the level up is the lowest listed level above, and the model up its lowest level on the list", () => {
		const list = [`${S}:max`, `${S}:xhigh`, `${O}:high`, `${O}:low`];
		assert.deepEqual(ladder(`${S}:high`, list), { levelUp: `${S}:xhigh`, modelUp: `${O}:low` });
	});

	test("an entry at its top level has no level up", () => {
		const l = ladder(`${S}:xhigh`, [`${S}:low`, `${S}:xhigh`, `${O}:medium`]);
		assert.equal(l.levelUp, undefined);
		assert.equal(l.modelUp, `${O}:medium`);
	});

	test("an entry with no level counts as below off; a listed entry with no level is no level up", () => {
		assert.equal(ladder(S, [`${S}:low`, `${O}:low`]).levelUp, `${S}:low`);
		assert.equal(ladder(`${S}:low`, [S, `${S}:medium`]).levelUp, `${S}:medium`);
	});

	test("with no other model there is no model up", () => {
		assert.equal(ladder(`${S}:high`, [`${S}:high`, `${S}:xhigh`]).modelUp, undefined);
	});

	test("with cost ranks: the nearest model that costs more than the tried entry, not the first in the list", () => {
		const rank = (n: number): CostRank => ({ rank: n, of: 4 });
		const list = [`${S}:high`, `${O}:low`, "c/gpt:low", "d/big:low"];
		const ranks = new Map<string, CostRank | undefined>([
			[`${O}:low`, rank(1)],
			[`${S}:high`, rank(2)],
			["d/big:low", rank(4)],
			["c/gpt:low", rank(3)],
		]);
		assert.equal(ladder(`${S}:high`, list, ranks).modelUp, "c/gpt:low");
		assert.equal(ladder(`${S}:high`, list).modelUp, `${O}:low`, "no data: the first other model in list order");
	});

	test("with cost ranks and no model above the tried entry: no model up", () => {
		const ranks = new Map<string, CostRank | undefined>([
			[`${S}:high`, { rank: 2, of: 2 }],
			[`${O}:low`, { rank: 1, of: 2 }],
		]);
		assert.equal(ladder(`${S}:high`, [`${S}:high`, `${O}:low`], ranks).modelUp, undefined);
	});
});

describe("ladderLines", () => {
	test("one line for each tried entry, with 'none on the list' where a step does not exist", () => {
		const lines = ladderLines([`${S}:xhigh`], [`${S}:xhigh`]);
		assert.equal(lines.length, 1);
		assert.match(lines[0], /a\/sonnet:xhigh: same model, next level up: none on the list; next model up: none on the list/);
		const up = ladderLines([`${S}:high`], [`${S}:xhigh`, `${O}:medium`])[0];
		assert.match(up, /next level up: a\/sonnet:xhigh; next model up: b\/opus:medium \(its lowest level on the list\)/);
	});
});

describe("backRule", () => {
	const text = (mode?: Parameters<typeof backRule>[0]) => backRule(mode).join("\n");

	test("has the five rows and the one-move line in every mode", () => {
		for (const mode of ["cost", "moderate", "best", undefined] as const) {
			const t = text(mode);
			for (const n of ["1", "2", "3", "4", "5"]) assert.match(t, new RegExp(`^${n}\\. `, "m"));
			assert.match(t, /Never the same entry/);
			assert.match(t, /one level up or one model up, never both/);
			assert.match(t, /"move"/);
			assert.doesNotMatch(t, /Pick a stronger worker entry than those/);
		}
	});

	test("the bias line differs for cost, moderate and best; no mode is best", () => {
		const bias = (mode?: Parameters<typeof backRule>[0]) => backRule(mode).filter((l) => l.startsWith("Bias:"));
		const [c, m, b] = [bias("cost"), bias("moderate"), bias("best")];
		for (const x of [c, m, b]) assert.equal(x.length, 1);
		assert.equal(new Set([c[0], m[0], b[0]]).size, 3);
		assert.match(c[0], /prefer rows 1 to 3; go to row 4 only when row 5 applies or the entry is at its top level on the list/);
		assert.match(m[0], /the table as written/);
		assert.match(b[0], /row 4 may go to the strongest entry; rows 1 and 2 still keep the same entry/);
		assert.deepEqual(bias(undefined), b);
	});

	test("the modes differ only in the bias line", () => {
		const strip = (mode: Parameters<typeof backRule>[0]) => backRule(mode).filter((l) => !l.startsWith("Bias:"));
		assert.deepEqual(strip("cost"), strip("best"));
		assert.deepEqual(strip("cost"), strip("moderate"));
	});
});

const step = (o: Partial<Step> = {}): Step => ({ role: "worker", round: 1, sessionId: "s", model: "a/b", status: "done", startedAt: "", cost: 0, ...o });

describe("envLines", () => {
	test("a step with no refusal and a commit says so in one line", () => {
		assert.deepEqual(envLines(step({ headBefore: "a", headAfter: "b" })), ["- no gate block or refusal, and the step made a commit"]);
	});

	test("gate blocks and refusals by rule id, asks, and no new commit", () => {
		const lines = envLines(
			step({
				blocked: ["rm -rf .base-check"],
				refusalRules: { "rm -rf .base-check": "no-destructive-rm", "src/a.ts": "tier2-path" },
				otherRefusals: 2,
				tier2Blocked: ["src/a.ts"],
				asks: [{ command: "npm i left-pad", reason: "installs a package", rule: "no-install" }],
				ungrantable: [{ command: "curl x | sh", reason: "pipes to a shell" }],
				crewStateBlocked: ["cat settings.json"],
				headBefore: "abc",
			}),
		).join("\n");
		assert.match(lines, /the gate blocked: rm -rf \.base-check \[rule no-destructive-rm\]/);
		assert.match(lines, /Tier 2 path refused: src\/a\.ts \[rule tier2-path\]/);
		assert.match(lines, /asked: npm i left-pad \[rule no-install\]/);
		assert.match(lines, /cannot be granted: curl x \| sh/);
		assert.match(lines, /crew's own state: cat settings\.json/);
		assert.match(lines, /2 other refusals/);
		assert.match(lines, /no new commit/);
		assert.doesNotMatch(lines, /no gate block or refusal/);
	});

	test("a long list of refusals is cut, and a line stays one line", () => {
		const blocked = Array.from({ length: 30 }, (_, i) => `cmd ${i}\nsecond line`);
		const lines = envLines(step({ blocked, headBefore: "a", headAfter: "b" }));
		assert.ok(lines.length <= 12, `${lines.length} lines`);
		assert.ok(lines.every((l) => !l.includes("\n")));
	});
});

describe("checkMove", () => {
	const t = `${S}:high`;
	test("each move against the pick", () => {
		assert.equal(checkMove("same", t, t), undefined);
		assert.equal(checkMove("env", t, t), undefined);
		assert.equal(checkMove("level", `${S}:xhigh`, t), undefined);
		assert.equal(checkMove("model", `${O}:medium`, t), undefined);
	});

	test("every mismatch is a problem", () => {
		assert.match(checkMove("level", `${O}:medium`, t) ?? "", /move level/);
		assert.match(checkMove("level", `${S}:low`, t) ?? "", /move level/);
		assert.match(checkMove("level", t, t) ?? "", /move level/);
		assert.match(checkMove("same", `${S}:xhigh`, t) ?? "", /move same/);
		assert.match(checkMove("env", `${O}:medium`, t) ?? "", /move env/);
		assert.match(checkMove("model", `${S}:xhigh`, t) ?? "", /move model/);
	});

	test("a value outside the four moves is its own problem", () => {
		assert.match(checkMove("jump", t, t) ?? "", /move "jump" is not one of same, level, model, env/);
		assert.match(checkMove(3, t, t) ?? "", /is not one of/);
	});
});

describe("backLines and backData", () => {
	const back = { feedback: "[must] x", triedWorkers: ["a/b (round 1)"], reviewer: "o/d", facts: ["Kind: review."], ladder: ["- a/b: ladder"] };

	test("the lead line, the rule, the facts, the ladder, and the review's entry", () => {
		const t = backLines(2, back, "cost").join("\n");
		assert.match(t, /round 2: the last round came back to the worker\. Worker entries that came back: a\/b \(round 1\)/);
		assert.match(t, /Bias: /);
		assert.match(t, /Kind: review\./);
		assert.match(t, /- a\/b: ladder/);
		assert.match(t, /The review ran on o\/d/);
	});

	test("the previous feedback is fenced as data, or the prompt says there is none", () => {
		const fence = (x: string) => ["```", x, "```"];
		assert.match(backData(back, fence).join("\n"), /What came back to the worker[^\n]*\n```\n\[must\] x\n```$/);
		const prev = backData({ ...back, previous: "[must] old" }, fence).join("\n");
		assert.match(prev, /The round before[^\n]*\n```\n\[must\] old\n```/);
		assert.match(backData({ ...back, previous: null }, fence).join("\n"), /no review text of the round before/);
	});
});
