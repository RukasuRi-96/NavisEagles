import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, timingSafeEqual } from 'node:crypto';
import { config, isConfigured } from './config.js';
import { ProjectStore } from './store.js';
import { createApi } from './api.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function createApp() {
  const store = new ProjectStore(config.dataDir);
  await store.init();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');

  // ------------------------------------------------ optional shared access code
  const AUTH_COOKIE = 'ne_auth';
  const authToken = config.accessCode
    ? createHash('sha256').update(`naviseagles:${config.accessCode}`).digest('hex')
    : null;

  const cookies = (req) => Object.fromEntries(
    String(req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p.length === 2),
  );
  const same = (a, b) => {
    const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
    return x.length === y.length && timingSafeEqual(x, y);
  };

  app.use('/api', (req, res, next) => {
    req.authenticated = !authToken || same(cookies(req)[AUTH_COOKIE] || '', authToken);
    if (req.authenticated || req.path === '/config' || req.path === '/login') return next();
    res.status(401).json({ error: 'Access code required' });
  });

  app.post('/api/login', express.json(), (req, res) => {
    if (!authToken) return res.json({ ok: true });
    const hashed = createHash('sha256').update(`naviseagles:${String(req.body?.code || '').trim()}`).digest('hex');
    if (!same(hashed, authToken)) return res.status(401).json({ error: 'Wrong access code' });
    const secure = req.secure ? '; Secure' : '';
    res.set('Set-Cookie', `${AUTH_COOKIE}=${authToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure}`);
    res.json({ ok: true });
  });

  app.post('/api/logout', (req, res) => {
    res.set('Set-Cookie', `${AUTH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    res.json({ ok: true });
  });

  app.use('/api', createApi(store));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // ------------------------------------------------ static files
  // index.html names the Autodesk Viewer version to load from the CDN.
  const indexHtml = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8')
    .replaceAll('__VIEWER_VERSION__', config.viewerVersion);
  app.get(['/', '/index.html'], (req, res) => res.type('html').set('Cache-Control', 'no-cache').send(indexHtml));
  app.use('/vendor/icons', express.static(path.join(root, 'node_modules/lucide-static/icons'), { maxAge: '7d' }));
  app.use(express.static(path.join(root, 'public'), { maxAge: 0, index: false }));

  // ------------------------------------------------ errors
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error(err);
    const message = err.type === 'entity.too.large' ? 'The upload is too large' : err.message || 'Server error';
    res.status(status >= 400 && status < 600 ? status : 500).json({ error: message });
  });

  return app;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const app = await createApp();
  app.listen(config.port, () => {
    console.log(`NavisEagles running at http://localhost:${config.port}`);
    if (!isConfigured()) {
      console.warn('! APS_CLIENT_ID / APS_CLIENT_SECRET are not set - copy .env.example to .env and fill them in.');
    }
    if (!config.accessCode) {
      console.warn('! APP_ACCESS_CODE is not set - anyone who can reach this port can use the app.');
    }
  });
}
