// The only place a renderer or GPU context is created. Always asks for the high-performance card,
// on WebGPU and on WebGL2 (three 0.188's own WebGL2 path drops powerPreference).
import { WebGPURenderer } from 'three/webgpu';

const PREF = 'high-performance';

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

// The card's name as people know it, out of what ANGLE or the adapter calls it.
export function cleanGpu(name) {
  let n = String(name || '');
  if (/swiftshader/i.test(n)) return 'SwiftShader (software)';
  const angle = n.match(/^ANGLE \((.*)\)$/);
  if (angle) n = angle[1].split(', ')[1] ?? angle[1];
  n = n.replace(/^ANGLE Metal Renderer: /, '').replace(/\((R|TM|C)\)/gi, '').replace(/\(0x[0-9a-f]+\)/gi, '')
    .replace(/\s*(Direct3D|OpenGL|Vulkan|D3D)\d*.*$/i, '').replace(/\s+Laptop GPU\b/i, '').replace(/\s+/g, ' ').trim();
  return n.replace(/^(intel|nvidia|amd|apple)\b/i, (v) => ({ intel: 'Intel', nvidia: 'NVIDIA', amd: 'AMD', apple: 'Apple' })[v.toLowerCase()]) || 'unknown GPU';
}

function adapterName(adapter) {
  const i = adapter.info || {};
  return i.description || [i.vendor, i.architecture, i.device].filter(Boolean).join(' ') || 'unknown GPU';
}

function glName(gl) {
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || 'unknown GPU');
}

// The card a high-performance WebGL2 context gets, asked on a canvas of its own that is given up at once.
function otherCard() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2', { powerPreference: PREF });
    if (!gl) return null;
    const name = glName(gl);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
  } catch { return null; }
}

// forced (?webgpu): also a software adapter, and whatever card it is
async function tryWebGPU(canvas, forced) {
  if (!navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: PREF, featureLevel: 'compatibility' });
  if (!adapter) return null;
  const fallback = adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter;
  if (fallback && !forced) return null;
  // Chrome on Windows may give WebGPU the built-in chip although asked for the fast card; WebGL2 sometimes gets it
  if (!forced && isWeakGpu(adapterName(adapter))) {
    const other = otherCard();
    if (other && !isWeakGpu(other)) return null;
  }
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

// The Windows setting does not always move the browser; its own switch does. A profile folder of its own makes the
// switch take effect while another window of the browser is open. Only for Chrome and Edge on Windows.
export function launchCommand(userAgent, origin, pathname) {
  if (!/Windows/.test(userAgent) || !/Chrome\//.test(userAgent)) return null;
  const browser = /Edg\//.test(userAgent) ? 'msedge' : 'chrome';
  return `${browser} --force_high_performance_gpu --user-data-dir=%LOCALAPPDATA%\\ChicagoGame --app=${origin}${pathname}`;
}

// On the start and pause menus: which card draws the game, and, where it is a weak one, what to do about it.
export function gpuNote(name, backend, parent) {
  const card = cleanGpu(name), line = document.createElement('div');
  line.id = 'gpu-line';
  line.textContent = `Graphics: ${card} · ${backend}`;
  parent.append(line);
  if (!isWeakGpu(name)) return null;
  const el = document.createElement('div');
  el.id = 'gpu-note';
  el.textContent = `The game is running on the slower graphics (${card}). If this PC has a dedicated card, on Windows 11:\n`
    + '1. Settings > System > Display > Graphics\n'
    + '2. Add or pick your browser (Chrome or Edge)\n'
    + '3. Options > High performance > Save\n'
    + '4. Close the browser completely, then open it again\n';
  const command = launchCommand(navigator.userAgent, location.origin, location.pathname);
  if (command) {
    const code = document.createElement('code'), copy = document.createElement('button');
    code.textContent = command;
    copy.textContent = 'Copy';
    copy.addEventListener('click', (e) => {
      e.stopPropagation();
      navigator.clipboard?.writeText(command).then(() => { copy.textContent = 'Copied'; }, () => {});
    });
    el.append('Still slow? Press Windows + R and paste this:\n', code, copy, '\nThat window has saves of its own.\n');
  }
  const close = document.createElement('button');
  close.textContent = 'Dismiss';
  close.addEventListener('click', (e) => {
    e.stopPropagation();
    el.remove(); // for this visit only: it is worth seeing again until the fast card is used
  });
  el.append(close);
  el.addEventListener('click', (e) => e.stopPropagation());
  (parent.parentElement ?? parent).append(el); // beside the panel, where no scrolling is needed to see it
  return el;
}
