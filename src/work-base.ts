import type { Job } from "./types.ts";

/** Where the job's first worker started: the commit before its work. */
export const firstWorker = (job: Job): string | undefined => job.steps.find((s) => s.role === "worker" && s.headBefore)?.headBefore;

/** Where the job's work starts: the merged base (#131), else where its first worker started, as the review and the push read it. */
export const workBase = (job: Job): string | undefined => job.syncedSha ?? firstWorker(job);
