/**
 * Secrets a step's commands never get (#205, #206): crew's own process keeps them for the models and Jev. A name with KEY, TOKEN,
 * SECRET, PASSWORD, PASSWD, CREDENTIAL or PRIVATE anywhere, in any letter case (AWS_BEARER_TOKEN_BEDROCK and
 * GOOGLE_APPLICATION_CREDENTIALS among them), or a value with a URL that holds a password (`postgres://user:pass@host`). Wider than
 * needed on purpose: a variable a step needs and that is no secret can be set by the step itself.
 */
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE/i;
const URL_PASSWORD = /\/\/[^\s/@:]*:[^\s/@]+@/;

export const isSecret = (name: string, value: string | undefined): boolean => SECRET_NAME.test(name) || URL_PASSWORD.test(value ?? "");

/** `env` without its secrets (`isSecret`) and unset values; `keep`: names a step needs anyway (ANTHROPIC_API_KEY for Claude Code's login). */
export const withoutSecrets = (env: NodeJS.ProcessEnv, keep: (name: string) => boolean = () => false): Record<string, string> =>
	Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined && (keep(e[0]) || !isSecret(e[0], e[1]))));
