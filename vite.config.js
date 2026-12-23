import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  // addons import plain "three"; point them at the WebGPU build so only one copy of three is loaded
  resolve: { alias: [{ find: /^three$/, replacement: 'three/webgpu' }] },
  optimizeDeps: { include: ['three/webgpu', 'three/tsl', 'three/addons/utils/BufferGeometryUtils.js', 'three/src/extras/lib/earcut.js'] },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
  worker: { format: 'es' },
});
