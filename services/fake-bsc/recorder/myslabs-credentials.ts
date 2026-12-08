/**
 * MySlabs credentials for one recorder run (CONTRACT.md, "Recorder: MySlabs").
 *
 * They come ONLY from the environment of this one process:
 * `MYSLABS_CLIENT_ID` and `MYSLABS_CLIENT_SECRET`, set by whoever starts the
 * command (the private wrapper reads them from the vault into that process's
 * environment, never into a file or a flag). They are removed from
 * `process.env` as they are read, held in one object, never logged, never
 * written to disk, never in an error.
 */
export interface MyslabsCredentials {
  clientId: string;
  clientSecret: string;
}

export const MYSLABS_ID_VAR = "MYSLABS_CLIENT_ID";
export const MYSLABS_SECRET_VAR = "MYSLABS_CLIENT_SECRET";

/** Printable ASCII with no space; a client id cannot hold `:` (Basic auth). */
const ID_RE = /^[\x21-\x39\x3b-\x7e]{1,256}$/;
const SECRET_RE = /^[\x21-\x7e]{1,512}$/;

/** Which of the two variables are set (for the dry run). Values are never read here. */
export function credentialsPresent(env: NodeJS.ProcessEnv = process.env): { clientId: boolean; clientSecret: boolean } {
  return { clientId: !!env[MYSLABS_ID_VAR], clientSecret: !!env[MYSLABS_SECRET_VAR] };
}

/** Reads, checks and removes the two variables. Errors name the variable, never a value. */
export function readMyslabsCredentials(env: NodeJS.ProcessEnv = process.env): MyslabsCredentials {
  const clientId = env[MYSLABS_ID_VAR];
  const clientSecret = env[MYSLABS_SECRET_VAR];
  delete env[MYSLABS_ID_VAR];
  delete env[MYSLABS_SECRET_VAR];
  if (!clientId) throw new Error(`${MYSLABS_ID_VAR} is not set in this process's environment`);
  if (!clientSecret) throw new Error(`${MYSLABS_SECRET_VAR} is not set in this process's environment`);
  if (!ID_RE.test(clientId)) throw new Error(`${MYSLABS_ID_VAR} is malformed (printable characters, no space and no colon)`);
  if (!SECRET_RE.test(clientSecret)) throw new Error(`${MYSLABS_SECRET_VAR} is malformed (printable characters, no space)`);
  return { clientId, clientSecret };
}
