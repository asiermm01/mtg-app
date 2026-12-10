import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    // Abre el navegador al arrancar con npm run dev.
    open: true,
    // La web llama a /api y Vite lo reenvía al servidor local.
    // La clave de la API se queda en el servidor.
    proxy: {
      '/api': 'http://127.0.0.1:3001',
    },
  },
});
