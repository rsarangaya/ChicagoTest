import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// the commit this build is made from, shown by F3 so that a report can say which version it is about
const commit = () => {
  try { return execSync('git rev-parse --short HEAD', { cwd: fileURLToPath(new URL('.', import.meta.url)), stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return 'unknown'; }
};

export default defineConfig({
  base: './',
  define: { __BUILD__: JSON.stringify(commit()) },
  // addons import plain "three"; point them at the WebGPU build so only one copy of three is loaded
  resolve: { alias: [{ find: /^three$/, replacement: 'three/webgpu' }] },
  optimizeDeps: { include: ['three/webgpu', 'three/tsl', 'three/addons/utils/BufferGeometryUtils.js', 'three/src/extras/lib/earcut.js'] },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
  worker: { format: 'es' },
});
