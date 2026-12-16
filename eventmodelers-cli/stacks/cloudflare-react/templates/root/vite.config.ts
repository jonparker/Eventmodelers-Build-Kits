import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// In production the cloudflare-d1 Worker serves this app and the API from one origin.
// Locally, the Vite dev server forwards the API's paths to `wrangler dev`, so the browser
// only ever talks to Vite and no CORS setup is needed.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const backend = env.VITE_BACKEND_URL || 'http://localhost:8787'

  return {
    plugins: [react()],
    server: {
      proxy: {
        '/api': backend,
        '/_system': backend,
        '/swagger.json': backend,
        '/api-docs': backend,
      },
    },
  }
})
