import { docs, type docs_v1 } from '@googleapis/docs';
import { auth, drive, type drive_v3 } from '@googleapis/drive';
import { sheets, type sheets_v4 } from '@googleapis/sheets';

import { GoogleClient, type GoogleClientApis } from './google-client.js';
import { GcloudTokenProvider, type TokenProvider } from './token.js';
import type { GoogleApi } from './types.js';

/**
 * Compose the production GoogleApi: googleapis SDK clients authenticated by
 * the injectable TokenProvider (gcloud by default), wrapped in GoogleClient
 * for backoff, pagination, and the per-tab export.
 */
export async function createGoogleApi(
  tokens: TokenProvider = /* istanbul ignore next */ new GcloudTokenProvider(),
): Promise<GoogleApi> {
  const oauth = new auth.OAuth2();
  oauth.setCredentials({ access_token: await tokens.getToken() });
  const driveClient = drive({ auth: oauth, version: 'v3' });
  const docsClient = docs({ auth: oauth, version: 'v1' });
  const sheetsClient = sheets({ auth: oauth, version: 'v4' });

  const apis: GoogleClientApis = {
    docsGet: async params =>
      docsClient.documents.get(params as docs_v1.Params$Resource$Documents$Get),
    driveGet: async params =>
      driveClient.files.get(params as drive_v3.Params$Resource$Files$Get),
    driveList: async params =>
      driveClient.files.list(params as drive_v3.Params$Resource$Files$List),
    drivesGet: async params =>
      driveClient.drives.get(params as drive_v3.Params$Resource$Drives$Get),
    sheetsBatchGet: async (spreadsheetId, ranges) =>
      sheetsClient.spreadsheets.values.batchGet({
        majorDimension: 'ROWS',
        ranges: [...ranges],
        spreadsheetId,
      }),
    sheetsGet: async params =>
      sheetsClient.spreadsheets.get(
        params as sheets_v4.Params$Resource$Spreadsheets$Get,
      ),
  };

  return new GoogleClient(apis, tokens, {
    onToken: token => {
      oauth.setCredentials({ access_token: token });
    },
  });
}
