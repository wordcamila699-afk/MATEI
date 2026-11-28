import * as xb from 'xrblocks';
import {FlightSimApp} from './FlightSimApp.ts';

function detectSoftwareWebGL(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  const isSoftwareGl = detectSoftwareWebGL();
  const options = new xb.Options();
  options.antialias = !isSoftwareGl;
  options.enableSimulator = false;
  options.xrButton.enabled = false;
  options.reticles.enabled = false;
  options.controllers.enabled = false;
  options.camera.near = 0.18;
  options.camera.far = 22000;

  xb.add(new FlightSimApp(isSoftwareGl));
  await xb.init(options);

  // On software WebGL (headless / SwiftShader), pace frames with afterDraw
  if (isSoftwareGl) {
    const renderer = xb.core.renderer as unknown as {
      setAnimationLoop: (cb: null) => void;
      getContext: () => WebGL2RenderingContext;
    };
    renderer.setAnimationLoop(null);
    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext();
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          window.setTimeout(cb, 80);
        }
      };
      window.setTimeout(poll, 5);
    };
    const tick = () => {
      xb.core.stepFrame(16.67);
      afterDraw(tick);
    };
    afterDraw(tick);
  }
});
