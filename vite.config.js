import { defineConfig } from 'vite';
import { resolve } from 'node:path';
export default defineConfig({
  plugins: [{
    name: 'markupia-turnstile-local-only',
    transformIndexHtml(html, ctx) {
      if (!ctx.server) return html;
      return html.replaceAll('0x4AAAAAAFrwPw0BerC6nJL3', '1x00000000000000000000AA');
    }
  }],
  server: { host: 'localhost', port: 5173, strictPort: true },
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        studio: resolve(import.meta.dirname, 'studio.html'),
        creator: resolve(import.meta.dirname, 'acessoryeditor.html'),
        game: resolve(import.meta.dirname, 'game.html')
      }
    }
  }
});
