import { describe, expect, it, vi } from 'vitest';

import { GcloudTokenProvider } from '../token.js';

describe('GcloudTokenProvider', () => {
  it('returns the trimmed token and caches it for the run', async () => {
    const exec = vi.fn().mockResolvedValue({ stdout: 'ya29.token\n' });
    const provider = new GcloudTokenProvider(exec);

    expect(await provider.getToken()).toBe('ya29.token');
    expect(await provider.getToken()).toBe('ya29.token');
    expect(exec).toHaveBeenCalledTimes(1);
    expect(exec).toHaveBeenCalledWith('gcloud', ['auth', 'print-access-token']);
  });

  it('fetches a fresh token after invalidate', async () => {
    const exec = vi
      .fn()
      .mockResolvedValueOnce({ stdout: 'first\n' })
      .mockResolvedValueOnce({ stdout: 'second\n' });
    const provider = new GcloudTokenProvider(exec);

    expect(await provider.getToken()).toBe('first');
    provider.invalidate();
    expect(await provider.getToken()).toBe('second');
    expect(exec).toHaveBeenCalledTimes(2);
  });

  it('explains a missing gcloud binary', async () => {
    const error = Object.assign(new Error('spawn gcloud ENOENT'), {
      code: 'ENOENT',
    });
    const provider = new GcloudTokenProvider(vi.fn().mockRejectedValue(error));

    await expect(provider.getToken()).rejects.toThrow(
      'gcloud not found on PATH',
    );
  });

  it('surfaces gcloud failures with reauthentication guidance', async () => {
    const error = Object.assign(new Error('exit 1'), {
      stderr: 'Reauthentication failed.',
    });
    const provider = new GcloudTokenProvider(vi.fn().mockRejectedValue(error));

    await expect(provider.getToken()).rejects.toThrow(
      /could not get an access token from gcloud: Reauthentication failed\.[\s\S]*gcloud auth login --enable-gdrive-access/,
    );
  });

  it('rejects an empty token', async () => {
    const provider = new GcloudTokenProvider(
      vi.fn().mockResolvedValue({ stdout: '\n' }),
    );

    await expect(provider.getToken()).rejects.toThrow(
      'gcloud returned an empty access token',
    );
  });
});

describe('defaultExec', () => {
  it('runs a binary directly and captures stdout', async () => {
    const { defaultExec } = await import('../token.js');
    const { stdout } = await defaultExec('printf', ['hello']);
    expect(stdout).toBe('hello');
  });
});

describe('gcloud failures without stderr', () => {
  it('falls back to the error message', async () => {
    const provider = new GcloudTokenProvider(
      vi.fn().mockRejectedValue(new Error('plain failure')),
    );

    await expect(provider.getToken()).rejects.toThrow(
      /could not get an access token from gcloud: plain failure/,
    );
  });
});
