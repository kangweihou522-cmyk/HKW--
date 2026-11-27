import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

function pdfAssets() {
  return {
    name: 'pdf-assets',
    closeBundle() {
      mkdirSync('dist/pdfjs', { recursive: true })
      for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
        const from = `node_modules/pdfjs-dist/${dir}`
        if (existsSync(from)) cpSync(from, `dist/pdfjs/${dir}`, { recursive: true })
      }
      cpSync('node_modules/pdfjs-dist/LICENSE', 'dist/pdfjs/LICENSE')
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [react(), pdfAssets()],
})
