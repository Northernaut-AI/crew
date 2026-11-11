/**
 * Built-in Tier 2 entries crew lists that the pinned gate (tests/fixtures/gate-rules.ts) does not have yet: northernaut-pi phase 0b added
 * them to its own list. The tests that compare crew's list with the fixture leave these out, and fail once the fixture has them: the pin
 * moved, so delete this file and the filter in those tests.
 */
export const AHEAD_OF_PIN: readonly string[] = ["**/.gitattributes"];
