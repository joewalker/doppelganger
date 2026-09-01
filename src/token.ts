import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/**
 * Supplies OAuth access tokens for the Google APIs. Implementations must be
 * safe to call repeatedly; invalidate discards any cached token so the next
 * getToken call fetches a fresh one (used after a 401).
 */
export interface TokenProvider {
  getToken(): Promise<string>;
  invalidate(): void;
}

export type Exec = (
  file: string,
  args: ReadonlyArray<string>,
) => Promise<{ readonly stdout: string }>;

/**
 * The production Exec: run a binary directly (no shell) and capture stdout.
 */
export const defaultExec: Exec = async (file, args) => {
  const result = await promisify(execFile)(file, [...args]);
  return { stdout: result.stdout };
};

const loginGuidance =
  'run: gcloud auth login --enable-gdrive-access\n' +
  'The Drive scope is required to read Docs and Sheets.';

/**
 * A TokenProvider that shells out to the gcloud CLI, caching the token for
 * the lifetime of the run.
 */
export class GcloudTokenProvider implements TokenProvider {
  readonly #exec: Exec;
  #token: string | undefined;

  constructor(exec: Exec = defaultExec) {
    this.#exec = exec;
  }

  async getToken(): Promise<string> {
    if (this.#token != null) {
      return this.#token;
    }
    let stdout: string;
    try {
      ({ stdout } = await this.#exec('gcloud', ['auth', 'print-access-token']));
    } catch (error) {
      const detail = error as NodeJS.ErrnoException & { stderr?: string };
      if (detail.code === 'ENOENT') {
        throw new Error(
          'gcloud not found on PATH; install the Google Cloud CLI',
        );
      }
      const reason = detail.stderr?.trim() ?? detail.message;
      throw new Error(
        `could not get an access token from gcloud: ${reason}\n${loginGuidance}`,
      );
    }
    const token = stdout.trim();
    if (token === '') {
      throw new Error('gcloud returned an empty access token');
    }
    this.#token = token;
    return token;
  }

  invalidate(): void {
    this.#token = undefined;
  }
}
