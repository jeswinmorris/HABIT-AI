import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

export default defineConfig({
  plugins: [react()], // <-- you need this
  base: './', // <-- important for Electron
  build: {
    outDir: 'dist/renderer',
    chunkSizeWarningLimit: 10000,
    rollupOptions: {
      output: {
        manualChunks: {
          tts: ['@mintplex-labs/piper-tts-web'],
          vosk: ['vosk-browser'],
          onnx: ['onnxruntime-web'],
          react: ['react', 'react-dom'],
        }
      }
    }
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src')
    }
  }
})