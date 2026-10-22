# Changelog

## [0.2.0] - 2026-10-22
### Added
- Phase 5: `crew improve`: coach, objective checks, 3-run arms per edit, fixed judge, reviewer-edit scoring on known-bad/good commits, replay on other jobs, local branch only.
- Jobs record each worker round's resulting commit (`headAfter`).
### Fixed
- Pi output is read line by line (a long step could run out of memory).
- Trial steps have a 10-minute limit; timeouts stop the whole process tree.
- CLI argument parsing (`positional`).

## [0.1.0] - 2026-10-22
### Added
- Phase 4: crew CLI (run, status, approve, reject, resume, log), PiEngine, durable logbook, 3-round review loop, approvals, cost cap, per-project .crew.json.
