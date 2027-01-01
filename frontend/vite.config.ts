import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const { VITE_SITE_URL } = loadEnv(mode, '.')
  return {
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
