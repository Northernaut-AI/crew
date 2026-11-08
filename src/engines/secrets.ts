/**
 * Secrets a step's commands never get (#205, #206): crew's own process keeps them for the models and Jev. A name with KEY, TOKEN,
 * SECRET, PASSWORD, PASSWD, CREDENTIAL or PRIVATE anywhere, in any letter case (AWS_BEARER_TOKEN_BEDROCK and
 * GOOGLE_APPLICATION_CREDENTIALS among them), or a value with a URL that holds a password (`postgres://user:pass@host`), but no proxy setting. Wider than
 * needed on purpose: a variable a step needs and that is no secret can be set by the step itself.
 */
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE/i;
const URL_PASSWORD = /\/\/[^\s/@:]*:[^\s/@]+@/;

/** Proxy settings stay even with a password in their URL: Claude Code and git need them to connect. */
const PROXY = /^(HTTPS?|ALL|NO)_PROXY$/i;

/** git's config from the environment goes as a whole: KEY drops each GIT_CONFIG_KEY_<n>, and a count with a key missing breaks every git call; a value can be a credential (`http.extraheader`). */
const GIT_CONFIG_ENV = /^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/i;

export const isSecret = (name: string, value: string | undefined): boolean => !PROXY.test(name) && (SECRET_NAME.test(name) || GIT_CONFIG_ENV.test(name) || URL_PASSWORD.test(value ?? ""));

/**
 * Ways to log in as you that are no secret by name (#209): the SSH agent, an askpass or credential helper (`*ASKPASS*`, so VS Code's
 * VSCODE_GIT_ASKPASS_* too), GIT_SSH_COMMAND (a key path), Git Credential Manager's GCM_*, and VS Code's git channel (VSCODE_GIT_IPC_HANDLE,
 * which its askpass asks). Dropped from every step (`stepEnv`); crew's own push runs in crew's process and keeps them.
 */
const LOGIN_ACCESS = /^(SSH_AUTH_SOCK|GIT_SSH_COMMAND|VSCODE_GIT_IPC_HANDLE)$|ASKPASS|^GCM_/i;
export const isLoginAccess = (name: string): boolean => LOGIN_ACCESS.test(name);

/** `env` without its secrets (`isSecret`) and unset values; `keep`: names a step needs anyway (ANTHROPIC_API_KEY for Claude Code's login). */
export const withoutSecrets = (env: NodeJS.ProcessEnv, keep: (name: string) => boolean = () => false): Record<string, string> =>
	Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined && (keep(e[0]) || !isSecret(e[0], e[1]))));
