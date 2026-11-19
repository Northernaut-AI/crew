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

export const isSecret = (name: string, value: string | undefined): boolean => !PROXY.test(name) && (SECRET_NAME.test(name) || URL_PASSWORD.test(value ?? ""));

/**
 * Ways to log in as you, or to change what git does, that are no secret by name (#209): the SSH agent, an askpass or credential helper
 * (`*ASKPASS*`, so VS Code's VSCODE_GIT_ASKPASS_* too), GIT_SSH_COMMAND (a key path), Git Credential Manager's GCM_*, VS Code's git
 * channel (VSCODE_GIT_IPC_HANDLE, which its askpass asks) and its CLI channel (VSCODE_IPC_HOOK_CLI), and git's config from the environment
 * (GIT_CONFIG_COUNT, GIT_CONFIG_KEY_<n>, GIT_CONFIG_VALUE_<n>, GIT_CONFIG_PARAMETERS) as a whole: it can carry an `http.extraheader`
 * credential or a helper, and change git's behaviour. Dropped from every step of every engine (`stepEnv`); crew's own push and gh calls
 * run in crew's process and keep them.
 */
export const LOGIN_ACCESS = /^(SSH_AUTH_SOCK|GIT_SSH_COMMAND|VSCODE_GIT_IPC_HANDLE|VSCODE_IPC_HOOK_CLI|GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+|PARAMETERS))$|ASKPASS|^GCM_/i;
export const isLoginAccess = (name: string): boolean => LOGIN_ACCESS.test(name);

/** `env` without its secrets (`isSecret`) and unset values; `keep`: names a step needs anyway (ANTHROPIC_API_KEY for Claude Code's login). */
export const withoutSecrets = (env: NodeJS.ProcessEnv, keep: (name: string) => boolean = () => false): Record<string, string> =>
	Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined && (keep(e[0]) || !isSecret(e[0], e[1]))));
