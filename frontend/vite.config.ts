import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const { VITE_SITE_URL } = loadEnv(mode, '.')
  const { API_PROXY_TARGET = 'http://localhost:3000' } = loadEnv(mode, '.', 'API_')
  return {
    server: { proxy: { '/api': API_PROXY_TARGET } },
    plugins: [
      react(),
      {
        name: 'share-preview',
        transformIndexHtml(html) {
          if (!VITE_SITE_URL) return html
          const { origin } = new URL(VITE_SITE_URL)
          return {
            html: html.replace('content="/og-image.png"', `content="${origin}/og-image.png"`),
            tags: [{ tag: 'meta', attrs: { property: 'og:url', content: origin } }],
          }
        },
      },
    ],
  }
})
