import { pruneCommandHelp } from './prune.js';
import { statusCommandHelp } from './status.js';
import { syncCommandHelp } from './sync.js';

/**
 * Combined command help, intended for people and LLM consumers.
 */
export const help = `doppelganger mirrors Google Drive files to the local filesystem so LLMs
and people can search them with tools like grep and rg. Google Docs become
markdown (one file per tab), Google Sheets become CSV (one file per tab).

${syncCommandHelp}
${statusCommandHelp}
${pruneCommandHelp}`;
