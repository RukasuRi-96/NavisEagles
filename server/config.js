import 'dotenv/config';
import path from 'node:path';

const env = process.env;

function defaultBucket(clientId) {
  const base = (clientId || 'local').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40);
  return `${base}-naviseagles`;
}

const region = String(env.APS_REGION || 'US').toUpperCase() === 'EMEA' ? 'EMEA' : 'US';

export const config = {
  port: Number(env.PORT || 8080),
  clientId: (env.APS_CLIENT_ID || '').trim(),
  clientSecret: (env.APS_CLIENT_SECRET || '').trim(),
  bucket: (env.APS_BUCKET || defaultBucket(env.APS_CLIENT_ID)).trim().toLowerCase(),
  region,
  accessCode: (env.APP_ACCESS_CODE || '').trim(),
  dataDir: path.resolve(env.DATA_DIR || './data'),
  // Autodesk Viewer version loaded from Autodesk's CDN. Pinned because the app
  // is tested against it; raise it after checking a newer 7.x release.
  viewerVersion: /^7\.\d+(\.\d+)?$/.test(String(env.VIEWER_VERSION || '').trim()) ? env.VIEWER_VERSION.trim() : '7.133',
  // Size of each upload part. S3 requires >= 5 MB per part (except the last).
  chunkSize: 32 * 1024 * 1024,
  // File types the app accepts for translation. NWF is handled separately
  // (it only references other files), see server/nwf.js.
  modelExtensions: ['nwd', 'nwc', 'rvt', 'ifc', 'dwg', 'dgn', 'fbx', 'skp', 'stp', 'step', 'iam', 'ipt', 'zip'],
};

export const isConfigured = () => Boolean(config.clientId && config.clientSecret);

export const viewerEnv = () => ({
  env: 'AutodeskProduction2',
  api: config.region === 'EMEA' ? 'streamingV2_EU' : 'streamingV2',
});
