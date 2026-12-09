import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'

/*
 * The till app has no design system of its own. It reads the one in apps/web
 * in place (ADR 0021): those files are used as they are, in one copy, so the
 * till always looks like the web app and nothing drifts.
 *
 *   "@/design/..."  the design system, in apps/web/src/design. Its own files
 *                   import each other by this name, so it must mean the same
 *                   thing here as it does there.
 *   "@web/..."      the three files of apps/web that hold the request
 *                   helper, the API's answer types and sign-in.
 *                   oxlint.config.ts allows nothing else.
 *   "@/..."         this app's own src.
 */
const web = fileURLToPath(new URL('../web', import.meta.url))
const src = fileURLToPath(new URL('./src', import.meta.url))

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  /*
   * One .env.local for both apps: this one reads apps/web/.env.local
   * (VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, and API_PROXY_TARGET for the
   * dev server). See apps/web/.env.example.
   *
   * As in apps/web, the browser talks to this dev server only and the server
   * passes /v1 on to the API, so the API needs no CORS rules.
   */
  const env = loadEnv(mode, web, '')
  const apiTarget = env.API_PROXY_TARGET || 'http://localhost:3000'

  return {
    envDir: web,
    // The tab's icon is the web app's too, read from where it is. Without one the
    // browser asks for /favicon.ico and logs a 404 on every load.
    publicDir: `${web}/public`,
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: [
        { find: /^@\/design\//, replacement: `${web}/src/design/` },
        { find: /^@web\//, replacement: `${web}/src/` },
        { find: /^@\//, replacement: `${src}/` },
      ],
      // The design files resolve React from apps/web and this app from here.
      // Both are the same installed copy; this makes that a rule.
      dedupe: ['react', 'react-dom'],
    },
    server: {
      // apps/web has 5173.
      port: 5174,
      strictPort: true,
      proxy: {
        '/v1': { target: apiTarget, changeOrigin: true },
      },
    },
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts'],
    },
  }
})
