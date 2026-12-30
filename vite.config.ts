import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readdirSync, readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'
import { applyMetaToHtml, JOIN_META, STATIC_PAGE_META } from './src/seo/pageMeta'

const packageJson = JSON.parse(readFileSync('./package.json', 'utf-8'))
// Subpath deploys (e.g. Tailscale Serve at /recta/) set VITE_BASE=/recta/.
// Normalize so assets, router basename and SW scope all agree.
const rawBase = process.env.VITE_BASE || '/'
const BASE = `/${rawBase.replace(/^\/+|\/+$/g, '')}${rawBase === '/' ? '' : '/'}`
const APP_VERSION = packageJson.version

// Plugin para injetar versão no Service Worker durante o build
const serviceWorkerVersionPlugin = () => {
  return {
    name: 'service-worker-version',
    writeBundle() {
      // Processar o sw.js no diretório dist após ser copiado do public/
      const swDistPath = resolve(__dirname, 'dist/sw.js')
      try {
        let swContent = readFileSync(swDistPath, 'utf-8')
        // Substituir qualquer versão (v1, v2, etc) pela versão atual do app
        swContent = swContent.replace(
          /const CACHE_NAME = ['"]recta-[^'"]+['"];?/,
          // The -static-v4 suffix forces a cache-name change on upgrade so
          // activate() purges caches written by older workers (v3 and
          // earlier could contain authenticated API responses; v4 adds
          // shell precaching and network-first stable-name statics).
          `const CACHE_NAME = 'recta-${APP_VERSION}-static-v4';`
        )
        writeFileSync(swDistPath, swContent, 'utf-8')
      } catch (error) {
        // Arquivo pode não existir ainda, ignorar silenciosamente
        console.warn('Service Worker não encontrado em dist/, pulando injeção de versão')
      }
    }
  }
}

// Precache list for the service worker: every hashed build asset,
// including lazy route chunks that index.html does not reference, so an
// installed PWA can open any route offline after the first visit. The
// worker re-validates each entry against its static-asset allowlist and
// resolves it inside its scope, so this file can never pull API or
// cross-origin content into Cache Storage.
const precacheManifestPlugin = () => {
  return {
    name: 'precache-manifest',
    writeBundle() {
      try {
        const files = readdirSync(resolve(__dirname, 'dist/assets'))
          .filter((file) => /\.(?:js|css)$/.test(file))
          .sort()
          .map((file) => `assets/${file}`)
        writeFileSync(
          resolve(__dirname, 'dist/precache-manifest.json'),
          JSON.stringify({ version: APP_VERSION, files }),
          'utf-8'
        )
      } catch (error) {
        console.warn('precache-manifest.json não gerado; SW usará o shell do index.html')
      }
    }
  }
}

// Dev-only CSP relaxation: Vite HMR / React Refresh inject inline scripts
// and the dev API usually runs on localhost. Production builds keep the
// strict policy from index.html untouched.
const devCspPlugin = () => {
  return {
    name: 'dev-csp',
    apply: 'serve' as const,
    transformIndexHtml(html: string) {
      return html
        .replace("script-src 'self'", "script-src 'self' 'unsafe-inline' 'unsafe-eval'")
        .replace("connect-src 'self'", "connect-src 'self' http://localhost:* http://127.0.0.1:* ws://localhost:*")
    },
  }
}

// Static copies of index.html with each public page's own meta tags, so link previews that don't
// run JS (WhatsApp, Discord, iMessage) show the right card. vercel.json rewrites the routes to them.
const staticPageMetaPlugin = () => {
  return {
    name: 'static-page-meta',
    writeBundle() {
      const indexHtml = readFileSync(resolve(__dirname, 'dist/index.html'), 'utf-8')
      for (const [path, meta] of Object.entries(STATIC_PAGE_META)) {
        writeFileSync(resolve(__dirname, `dist${path}.html`), applyMetaToHtml(indexHtml, meta, path), 'utf-8')
      }
      writeFileSync(resolve(__dirname, 'dist/join.html'), applyMetaToHtml(indexHtml, JOIN_META, '/join'), 'utf-8')
    }
  }
}

// https://vitejs.dev/config/
export default defineConfig({
  base: BASE,
  plugins: [react(), devCspPlugin(), serviceWorkerVersionPlugin(), precacheManifestPlugin(), staticPageMetaPlugin()],
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(packageJson.version),
  },
  build: {
    // Optimize chunk splitting for better caching
    rollupOptions: {
      output: {
        manualChunks: {
          // Vendor chunks
          'react-vendor': ['react', 'react-dom', 'react-router-dom'],
          'firebase-vendor': ['firebase/app', 'firebase/firestore', 'firebase/auth', 'firebase/analytics'],
          'ui-vendor': ['recharts', '@radix-ui/react-popover', 'cmdk'],
          'utils-vendor': ['date-fns', 'zod', 'react-hook-form', '@hookform/resolvers'],
        },
        // Ensure consistent chunk file names
        chunkFileNames: 'assets/[name]-[hash].js',
        entryFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash].[ext]',
      },
    },
    // Increase chunk size warning limit
    chunkSizeWarningLimit: 1000,
    // Source maps for production debugging (can be disabled for smaller builds)
    sourcemap: false,
    // Minify (using esbuild which is built-in, faster than terser)
    minify: 'esbuild',
    // Ensure assets are properly handled
    assetsDir: 'assets',
    // Build target for better compatibility
    target: 'esnext',
    // Ensure proper module format
    modulePreload: {
      polyfill: true,
    },
  },
  // Optimize dependencies
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-router-dom'],
  },
})

