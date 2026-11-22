import type { BenchPick, BenchRun, BenchSide, BenchTotals } from "./bench.ts";
import type { Job, Role } from "./types.ts";

const side = (s: BenchSide) => `${s.verdict ?? "no verdict"}, tests ${s.testsPassed === undefined ? "not run" : s.testsPassed ? "passed" : "failed"}, ${s.rounds} round${s.rounds === 1 ? "" : "s"}, touches ${s.touches ?? "unknown"}, $${s.cost.toFixed(2)}`;
const totalLine = (t: BenchTotals) => `${t.approved}/${t.jobs} approved, tests passed ${t.testsPassed}/${t.testsRun}, ${t.rounds} rounds, ${t.touches} touches (${t.touchesKnown} jobs known), $${t.cost.toFixed(2)}${t.pickerCost ? `, picker $${t.pickerCost.toFixed(2)}` : ""}`;
const pickLine = (p: Pick<NonNullable<Job["picks"]>, "models" | "why" | "problem">) => `${Object.entries(p.models).map(([role, m]) => `${role} ${m} (${p.why[role as Role] ?? ""})`).join("; ") || "none"}${p.problem ? ` (${p.problem})` : ""}`;
/** One pick of the replay (#373): the first one, then each later one with when it ran. A run saved before #373 has only the merged picks. */
const pickLogLine = (p: BenchPick) => `    ${p.after === "plan" ? "picks after the plan" : p.after === "review" ? `picks after round ${p.round - 1} came back` : "picks"}:  ${pickLine(p)}`;

/** What `crew bench` prints at the end. */
export function formatBench(run: BenchRun): string {
	return [
		`${run.id}  ${run.status}  $${run.costTotal.toFixed(2)}/$${run.costCap}  engine ${run.engine}${run.picker ? "  picker on" : ""}${run.note ? `  (${run.note})` : ""}`,
		...run.jobs.flatMap((j) => [
			`  ${j.jobId}  ${j.engine ?? run.engine}  ${j.status}${j.stop ? ` (${j.stop})` : ""}${j.error ? `: ${j.error}` : ""}${j.notComparable ? `; ${j.notComparable}` : ""}  ${j.task}`,
			`    now:    ${side(j.bench)}${Object.keys(j.touches).length ? ` [${Object.entries(j.touches).map(([c, n]) => `${c} ${n}`).join(", ")}]` : ""}`,
			...(j.pickLog ? j.pickLog.map(pickLogLine) : j.picks ? [`    picks:  ${pickLine(j.picks)}`] : []),
			`    before: ${side(j.original)}`,
			...(j.cleanup ? [`    cleanup failed: ${j.cleanup}`] : []),
		]),
		...(run.totals ? [`  total now:    ${totalLine(run.totals.bench)}`, `  total before: ${totalLine(run.totals.original)}`] : []),
		`  saved: ${run.id}.json in crew's bench folder`,
	].join("\n");
}
