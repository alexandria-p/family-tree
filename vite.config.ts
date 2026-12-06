import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Content-Security-Policy for the production build. GitHub Pages can't send
 * HTTP headers, so it goes in a <meta> tag. It blocks injected/third-party
 * scripts: only files served by this site may run.
 * When a backend is added, list its origin in connect-src / img-src
 * (e.g. https://<project>.supabase.co wss://<project>.supabase.co).
 */
const buildCsp = (supabaseUrl?: string) => {
  // The Supabase project (if configured) is the only other origin allowed: HTTPS API + WebSocket realtime.
  const sb = supabaseUrl ? new URL(supabaseUrl).origin : '';
  const sbWs = sb.replace(/^http/, 'ws'); // https → wss (and http → ws for local testing)
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'", // wasm needed by on-device OCR
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'", // canvas library positions cards with inline styles
    `img-src 'self' blob: data: ${sb}`.trim(),
    `connect-src 'self' blob: data: ${sb} ${sbWs}`.trim(),
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // any http:// request is sent as https:// instead (not for local testing against an http://127.0.0.1 backend)
    !sb || sb.startsWith('https:') ? 'upgrade-insecure-requests' : '',
  ]
    .filter(Boolean)
    .join('; ');
};

const csp = (CSP: string): Plugin => ({
  name: 'csp-meta',
  apply: 'build',
  transformIndexHtml: (html) =>
    html.replace(
      '<meta charset="UTF-8" />',
      `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />\n    <meta name="referrer" content="no-referrer" />`,
    ),
});

// GitHub Pages serves this repo at /family-tree/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_');
  return {
    base: '/family-tree/',
    plugins: [react(), csp(buildCsp(env.VITE_SUPABASE_URL))],
  };
});
