import { defineConfig } from 'vite';

export default defineConfig({
  // Относительный base позволяет открывать сборку и в корне (npm run preview),
  // и по подмаршруту /helpdesk/ внутри Nginx хостинга ByteBurners.
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
    },
  },
});
