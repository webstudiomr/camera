import { defineConfig } from 'vite';

// Build both HTML entry points. Without this, Vite only emits index.html
// and /invite.html returns a 404 on the deployed site.
export default defineConfig({
  build: {
    rollupOptions: {
      input: ['index.html', 'invite.html', 'recordings.html']
    }
  }
});
