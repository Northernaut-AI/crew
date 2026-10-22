export type Role = "planner" | "worker" | "reviewer";

export type JobStatus =
	| "planning"
	| "awaiting_plan_approval"
	| "working"
	| "reviewing"
	| "awaiting_push_approval"
	| "pushing"
	| "done"
	| "needs_human"
	| "over_budget"
	| "failed"
	| "cancelled";

export type StepStatus = "running" | "done" | "failed";

export interface Step {
	role: Role;
	round: number;
	sessionId: string;
	model: string;
	status: StepStatus;
	startedAt: string;
	endedAt?: string;
	output?: string;
	cost: number;
	error?: string;
}

export interface Job {
	id: string;
	task: string;
	repo: string;
	branch: string;
	status: JobStatus;
	round: number;
	steps: Step[];
	costTotal: number;
	costCap: number;
	createdAt: string;
	updatedAt: string;
	verdict?: "APPROVE" | "REQUEST CHANGES" | "NEEDS HUMAN";
	note?: string;
	prUrl?: string;
	/** Where to continue after a failure (set when status becomes "failed"). */
	resumeFrom?: JobStatus;
}

export interface StepRequest {
	role: Role;
	sessionId: string;
	model: string;
	tools: string[];
	prompt: string;
	cwd: string;
	/** True when continuing a step that was cut off. */
	resume: boolean;
}

export interface StepResult {
	text: string;
	cost: number;
}

/** The only thing the flow needs from an engine. Pi today; Pi Durable later. */
export interface Engine {
	runStep(request: StepRequest): Promise<StepResult>;
}

/** Side effects outside the model: git and GitHub. Swappable in tests. */
export interface Actions {
	prepareBranch(repo: string, branch: string): Promise<void>;
	hasCommits(repo: string, branch: string): Promise<boolean>;
	pushAndOpenPr(repo: string, branch: string, title: string, body: string): Promise<string>;
}
