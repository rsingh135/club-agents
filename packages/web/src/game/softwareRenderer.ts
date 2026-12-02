/**
 * Whether WebGL here is rasterised on the CPU (no usable GPU: a VM, a remote
 * desktop, a blocklisted driver, headless Chromium in CI). The world's
 * fill-heavy vector scene costs far more there, and 4x MSAA about doubles it,
 * so the renderer turns antialiasing off on these machines.
 */
const SOFTWARE_RENDERERS =
  /swiftshader|llvmpipe|softpipe|software rasterizer|microsoft basic render/i;

export function isSoftwareRendererName(renderer: string): boolean {
  return SOFTWARE_RENDERERS.test(renderer);
}

/** Asks a throw-away WebGL context for its renderer; `false` when it will not say. */
export function usesSoftwareRenderer(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    if (!gl) return false;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name: unknown = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return typeof name === 'string' && isSoftwareRendererName(name);
  } catch {
    return false;
  }
}
