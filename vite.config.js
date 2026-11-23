import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: '/staff/',
  plugins: [react()],
  build: { outDir: 'dist' },
  server: {
    proxy: {
      '/staff-api': {
        target: 'http://localhost:80',
        changeOrigin: true
      }
    }
  }
})
