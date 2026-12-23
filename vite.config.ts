import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [tailwindcss()],
  server: {
    watch: {
      ignored: ['**/.gradle-build/**', '**/android/**', '**/dist/**', '**/brain/**'],
    },
  },
  build: {
    outDir: 'dist',
    target: 'es2022',
  },
  optimizeDeps: {
    include: ['pdfjs-dist', 'jszip', 'mammoth', 'marked', 'lucide'],
  },
});