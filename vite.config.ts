import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // Relative asset paths so the build works from any folder (e.g. GitHub Pages).
  base: './',
  build: {
    // three.js alone is ~650 kB (the 3D view, loaded only when opened).
    chunkSizeWarningLimit: 700,
    rolldownOptions: {
      output: {
        // React and the big-number library change far less often than the
        // game: in their own files, browsers keep them cached across updates.
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: 'numbers', test: /node_modules[\\/]break_eternity\.js[\\/]/ },
            // three.js: only fetched when someone opens the 3D view.
            { name: 'three', test: /node_modules[\\/]three[\\/]/ },
          ],
        },
      },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
