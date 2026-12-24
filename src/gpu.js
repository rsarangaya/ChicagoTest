// The only place a renderer or GPU context is created. Always asks for the high-performance card,
// on WebGPU and on WebGL2 (three 0.188's own WebGL2 path drops powerPreference).
import { WebGPURenderer } from 'three/webgpu';

const PREF = 'high-performance';
const NOTE_KEY = 'chicago.gpuNoteDismissed';

// Clearly integrated or software GPUs. Apple and Intel Arc are never flagged.
export function isWeakGpu(name) {
  if (!name || /apple|\barc\b/i.test(name)) return false;
  return /swiftshader|llvmpipe|softpipe|basic render|software/i.test(name)
    || /intel.*\b(uhd|iris|hd)\b|\b(uhd|iris|hd) graphics/i.test(name)
    // WebGPU often gives only vendor and architecture; these Intel ones are integrated
    || /^intel (gen-?\d|xe-lp)/i.test(name)
    // "AMD Radeon(TM) Graphics" with no model number after it
    || /radeon(\(tm\))? graphics(?!\s*(rx\s*)?\d)/i.test(name);
}

function adapterName(adapter) {
  const i = adapter.info || {};
  return i.description || [i.vendor, i.architecture, i.device].filter(Boolean).join(' ') || 'unknown GPU';
}

function glName(gl) {
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || 'unknown GPU');
}

async function tryWebGPU(canvas, allowSoftware) {
  if (!navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: PREF, featureLevel: 'compatibility' });
  if (!adapter) return null;
  const fallback = adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter;
  if (fallback && !allowSoftware) return null;
  const renderer = new WebGPURenderer({ canvas, antialias: true, powerPreference: PREF, reversedDepthBuffer: true });
  renderer._getFallback = null; // we do the WebGL2 fallback ourselves, with the right attributes
  await renderer.init();
  return { renderer, canvas, backend: 'WebGPU', gpu: adapterName(adapter) };
}

async function webgl(canvas) {
  const context = canvas.getContext('webgl2', { powerPreference: PREF, antialias: true, alpha: true, depth: true, stencil: false });
  if (!context) throw new Error('This browser has neither WebGPU nor WebGL2.');
  const renderer = new WebGPURenderer({ canvas, context, forceWebGL: true, antialias: true, powerPreference: PREF, reversedDepthBuffer: true });
  await renderer.init();
  return { renderer, canvas, backend: 'WebGL2', gpu: glName(context) };
}

// ?webgl forces WebGL2; ?webgpu also accepts a software adapter (headless testing).
export async function createRenderer(canvas) {
  const q = new URLSearchParams(globalThis.location?.search || '');
  let result = null;
  if (!q.has('webgl')) {
    try {
      result = await tryWebGPU(canvas, q.has('webgpu'));
    } catch (err) {
      console.warn('WebGPU failed, using WebGL2:', err);
      // a canvas cannot change context type, so start again on a fresh one
      const fresh = canvas.cloneNode(false);
      canvas.replaceWith?.(fresh);
      canvas = fresh;
    }
  }
  return result || webgl(canvas);
}

// Small dismissible hint on the pause / start screen when the browser picked a weak GPU.
export function gpuNote(name, parent) {
  if (!isWeakGpu(name)) return null;
  try { if (localStorage.getItem(NOTE_KEY)) return null; } catch { /* private mode */ }
  const el = document.createElement('div');
  el.id = 'gpu-note';
  el.textContent = `Running on ${name}. If this PC has a dedicated graphics card, set your browser to High performance in Windows Settings > System > Display > Graphics, then restart it.`;
  const close = document.createElement('button');
  close.textContent = 'Dismiss';
  close.addEventListener('click', (e) => {
    e.stopPropagation();
    el.remove();
    try { localStorage.setItem(NOTE_KEY, '1'); } catch { /* private mode */ }
  });
  el.append(close);
  parent.append(el);
  return el;
}
