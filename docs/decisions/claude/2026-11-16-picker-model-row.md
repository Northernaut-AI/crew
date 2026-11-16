# The picker's own model row in Settings, and its suggestion

Superseded in part by `2026-11-16-picker-best-entry-and-later-picks.md`: the default and the suggestion. The row's place still stands.

## Context

The model picker (ADR 0037) runs one step per job on `models.picker` (default `anthropic/claude-haiku-5-5:low`). The settings already accepted that key, but the panel had no row for it. The user asked for a choice of the picker's model and reasoning in the panel, with a suggestion as a hint.

## Decision

- Show the picker's row (model, reasoning, fallback, suggestions) inside the "Let the AI pick models" section, not in "Model for each role". It folds away with the picker switch off. Save changes reads it with the other role rows.
- Suggest `anthropic/claude-sonnet-5-5:low`. Offer `anthropic/claude-haiku-5-5:low` (the default) as the cheaper choice.
- Keep the default as it is.

## Alternatives rejected

- A picker row in "Model for each role": far from the section that the user thinks about.
- A new settings key: `models.picker` already does the job.
- Change the default to Sonnet: the default is ADR 0037's choice. The hint lets the user choose.

## Why

The picker answers once per job, with a short answer. Its cost is small. A bad pick moves every planner, worker and reviewer step to a wrong model, and that costs much more. A mid model at a low level judges the task better for a small extra cost. The suggestion is a judgement, not a benchmark.

## Consequences

- `ROLE_INFO` in `src/panel/ui/models.js` has a `picker` entry.
- At a folder scope, the row sets that folder's `models.picker`, like the other rows.
