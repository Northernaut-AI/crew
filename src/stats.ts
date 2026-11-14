import type { Job, Role } from "./types.ts";

export interface RoleStats { steps: number; failed: number; p50Ms: number; p95Ms: number; costUsd: number }
export interface Stats {
	jobs: number;
	byStatus: Record<string, number>;
	totalCostUsd: number;
	byRole: Record<Role, RoleStats>;
}

const ROLES: Role[] = ["planner", "reproducer", "worker", "reviewer", "coach", "triager", "picker"];

/** Nearest-rank percentile of an ascending list; 0 for an empty list. */
function percentile(sorted: number[], q: number): number {
	return sorted.length ? sorted[Math.ceil(q * sorted.length) - 1] : 0;
}

/** Step time and cost per role. Steps without a valid `endedAt` (still running) count, but stay out of the times. */
export function jobStats(jobs: Job[]): Stats {
	const byStatus: Record<string, number> = {};
	const byRole = {} as Record<Role, RoleStats>;
	const times = {} as Record<Role, number[]>;
	for (const r of ROLES) {
		byRole[r] = { steps: 0, failed: 0, p50Ms: 0, p95Ms: 0, costUsd: 0 };
		times[r] = [];
	}
	let totalCostUsd = 0;
	for (const job of jobs) {
		byStatus[job.status] = (byStatus[job.status] ?? 0) + 1;
		for (const s of job.steps) {
			const r = byRole[s.role];
			if (!r) continue; // a role from a newer crew: ignore
			r.steps++;
			if (s.status === "failed") r.failed++;
			r.costUsd += s.cost;
			totalCostUsd += s.cost;
			const ms = s.endedAt ? Date.parse(s.endedAt) - Date.parse(s.startedAt) : NaN;
			if (Number.isFinite(ms)) times[s.role].push(ms);
		}
	}
	for (const r of ROLES) {
		const t = times[r].sort((a, b) => a - b);
		byRole[r].p50Ms = percentile(t, 0.5);
		byRole[r].p95Ms = percentile(t, 0.95);
	}
	return { jobs: jobs.length, byStatus, totalCostUsd, byRole };
}

const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/** The `crew stats` table: roles with no steps are skipped. */
export function formatStats(s: Stats): string {
	const rows = (Object.entries(s.byRole) as [Role, RoleStats][]).filter(([, r]) => r.steps > 0);
	const line = (c: string[]) => `${c[0].padEnd(11)}${c[1].padStart(6)}${c[2].padStart(8)}${c[3].padStart(10)}${c[4].padStart(10)}${c[5].padStart(10)}`;
	return [
		`${s.jobs} jobs: ${Object.entries(s.byStatus).map(([k, v]) => `${v} ${k}`).join(", ") || "none"}`,
		...(rows.length ? [line(["role", "steps", "failed", "p50", "p95", "cost"]), ...rows.map(([n, r]) => line([n, `${r.steps}`, `${r.failed}`, secs(r.p50Ms), secs(r.p95Ms), `$${r.costUsd.toFixed(2)}`]))] : []),
		`total cost: $${s.totalCostUsd.toFixed(2)}`,
	].join("\n");
}
