# 0015. A fallback model per role

Date: 2026-11-06
Status: Proposed
Deciders: Furkan

## Context
Each role had one model. When that model could not run (credit used up, a quota or rate limit, a model name the provider does not know, a login error), Pi ended the run with `stopReason: "error"`, crew threw `pi run did not finish cleanly`, and the job failed (#117). A person then changed the model and resumed. Unattended jobs and list runs stopped for a reason that had nothing to do with the code.

This changes how the engine's result is read and which model a step runs on, so CONTRIBUTING asks for an ADR.

## Decision
A role's model in `settings.json` or `.crew.json` is a name, as before, or `{ "model": ..., "fallback": ... }`. When Pi ends a step with `stopReason: "error"` and its `errorMessage` matches one pattern of `FALLBACK_PATTERNS` (`src/flow-fallback.ts`: quota, credit or billing, rate limit, model not found, auth), crew runs that step once more, at once, on the fallback: a new Pi session with the whole prompt. The step records the model it ran on and what it fell back from, with the reason (provider text redacted, one line); `crew status` and the job page show it. Both fail: one error that names both, and the step goes back to its own model, so a resume starts from the model you chose. Every local model step is also checked against the vendor rule with the models the job already ran on. Every attempt's cost counts against the job's cap and crew's spending cap. A layer that names a role replaces its model and fallback both, and `--model` for one job has no fallback. The vendor rule covers every worker and reviewer pair a job can reach, at save and load time; at run time, a fallback that would share a vendor with a model the other role already ran on in this job fails the step instead. Crew does not fall back over a cap, on a cancel, or on anything that is not a provider error: a gate block, a failed test, bad output, a timeout or an error it cannot classify.

## Options considered
- Retry the same model: Pi already retries what it can (rate limits). A crew loop on top would only wait longer, and spend.
- Fall back on any failed step (rejected): a gate block, a failed test or bad output is not the model's fault, and a second model would only try again what the gate or the tests refused.
- Read Pi's stderr and exit code too: a missing login (`No API key found`) exits before any message. Not chosen for now: stderr is free text from many places, and the rule is "Pi's stopReason and errorMessage" only.
- A fallback with its own layer order (rejected): a fallback chosen for one model could outlive it under another layer's model.

## Consequences
A job can finish on a model you set only as a fallback. The vendor rule still holds, also with the fallbacks, and the job page names every fallback a step used. A provider error crew does not know stays a failure: the list of patterns is the one place to grow. The fallback name passes the same `SAFE_ARG` check before it reaches Pi's command line. Not covered: the durable engine (its errors carry no `errorMessage`), `crew improve`, and an error from Pi's start (no login), which still fails the step.
