(function () {
  'use strict';

  const GLYPHS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
    'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P',
    'a', 'b', 'c', 'd', 'e', 'f',
    '{', '}', '[', ']', '<', '>', '/', '\\', ':', ';', '=', '+', '-', '*', '|', '~',
    '{}', '[]', '=>', '/>', 'MCP', 'API', 'AI', 'JSON',
    'YAML', 'vec[]', 'async', 'await', '{id}', 'null', 'fn()', 'ctx'];
  const vertex = `
    precision highp float;
    attribute vec4 aSeed;
    uniform vec2 uSize;
    uniform vec2 uPointer;
    uniform float uTime;
    uniform float uDpr;
    uniform float uPointMax;
    uniform float uPointerActive;
    varying float vGlyph;
    varying float vFade;
    varying float vHue;
    void main() {
      float layer = floor(aSeed.z*3.);
      float depth = .28 + layer*.34;
      float lane = floor(aSeed.x*38.)/38.;
      float packet = floor(aSeed.y*12.)/12. + fract(aSeed.w*91.)*.045;
      float travel = fract(packet + lane*.73 + uTime*(.009 + depth*.009));
      float bend = sin(travel*7. + lane*16. + layer*2.)*.035;
      bend += sin(travel*13. + lane*9.)*.012;
      vec2 p = vec2(lane + bend, travel);
      p.x += sin(uTime*.035 + layer*2.)*.008*depth;
      vec2 delta = (p-uPointer)*uSize;
      float influence = exp(-dot(delta,delta)/22000.)*uPointerActive;
      p += normalize(delta+vec2(.01)) * influence*.025*depth;
      p += (uPointer-.5)*.014*depth*uPointerActive;
      bool snippet = aSeed.w > .985;
      vGlyph = snippet ? 48. + floor(fract(aSeed.w*173.)*16.) : floor(fract(aSeed.w*173.)*48.);
      float size = snippet ? mix(30.,48.,depth) : mix(14.,26.,depth);
      gl_PointSize = min(uPointMax,size*uDpr);
      gl_Position = vec4(p.x*2.-1.,1.-p.y*2.,0.,1.);
      float edges = smoothstep(0.,.09,travel)*(1.-smoothstep(.88,1.,travel));
      float quietCenter = mix(.35,1.,smoothstep(.05,.42,abs(p.x-.5)));
      vFade = edges*quietCenter*(.42 + depth*.4);
      vHue = fract(aSeed.x*17. + aSeed.z*3.);
    }`;
  const fragment = `
    precision mediump float;
    uniform sampler2D uAtlas;
    uniform float uLight;
    varying float vGlyph;
    varying float vFade;
    varying float vHue;
    void main() {
      vec2 uv = (vec2(mod(vGlyph,8.),floor(vGlyph/8.)) + gl_PointCoord)/vec2(8.,8.);
      float alpha = texture2D(uAtlas,uv).a*.9;
      vec3 cyan = vec3(0.,.831,1.);
      vec3 blue = vec3(.141,.365,1.);
      vec3 violet = vec3(.545,.361,.965);
      vec3 color = vHue < .65 ? mix(blue,cyan,vHue/.65) : mix(cyan,violet,(vHue-.65)/.35);
      color = mix(color,vec3(.87,.94,1.),smoothstep(.985,1.,vHue)*.65);
      color = mix(color,color*vec3(.32,.42,.62),uLight);
      float opacity = alpha*vFade*mix(.84,.8,uLight);
      gl_FragColor = vec4(color,opacity);
    }`;

  function density(width, height, memory, cores) {
    const constrained = (memory && memory <= 4) || (cores && cores <= 4);
    return Math.round(Math.max(600, Math.min(constrained ? 2200 : 7200, width*height/300)));
  }

  function adaptDensity(count, maximum, frameMs) {
    if (frameMs > 24) return Math.max(Math.min(600, maximum), Math.floor(count*.78));
    if (frameMs < 18) return Math.min(maximum, Math.ceil(count*1.08));
    return count;
  }

  function init({ button, defaultEnabled = false } = {}) {
    if (!button) return null;
    if (button.codeRain) return button.codeRain;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const canvas = document.createElement('canvas');
    canvas.className = 'snfx-code-rain';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.hidden = true;
    document.body.appendChild(canvas);
    let enabled = false, disposed = false, failed = false, lost = false;
    let gl, program, buffer, texture, uniforms, maximum = 0, count = 0, targetCount = 0;
    let frame = 0, previous = 0, elapsed = 0, average = 16.7, sampled = 0;
    let width = 1, height = 1, dpr = 1, light = 0;
    let pointerX = .5, pointerY = .5, targetX = .5, targetY = .5, pointer = 0, targetPointer = 0;

    function warn(error) {
      console.warn('[Code Rain] Background unavailable:', error);
      failed = true;
      pause();
      canvas.hidden = true;
      syncButton();
    }
    function pause() {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      previous = 0;
      sampled = 0;
      average = 16.7;
    }
    function syncButton() {
      button.classList.toggle('active', enabled && !failed);
      button.setAttribute('aria-pressed', String(enabled && !failed));
      button.disabled = failed;
      button.title = failed ? 'Code Rain unavailable: WebGL could not start'
        : motion.matches ? 'Code Rain: still image (reduced motion)' : 'Toggle Code Rain';
    }
    function shader(type, text) {
      const result = gl.createShader(type);
      gl.shaderSource(result, text);
      gl.compileShader(result);
      if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) {
        const message = gl.getShaderInfoLog(result);
        gl.deleteShader(result);
        throw new Error('Shader compilation failed: '+message);
      }
      return result;
    }
    function release() {
      if (!gl || lost) return;
      if (buffer) gl.deleteBuffer(buffer);
      if (texture) gl.deleteTexture(texture);
      if (program) gl.deleteProgram(program);
      program = buffer = texture = null;
    }
    function build() {
      gl = canvas.getContext('webgl', {
        alpha: true, antialias: false, depth: false, stencil: false,
        powerPreference: 'low-power', premultipliedAlpha: true,
      });
      if (!gl) throw new Error('WebGL is not available');
      const vs = shader(gl.VERTEX_SHADER, vertex);
      let fs;
      try {
        fs = shader(gl.FRAGMENT_SHADER, fragment);
        program = gl.createProgram();
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
          throw new Error('Shader linking failed: '+gl.getProgramInfoLog(program));
        }
      } finally {
        gl.deleteShader(vs);
        if (fs) gl.deleteShader(fs);
      }
      gl.useProgram(program);
      buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      const seeds = new Float32Array(7200*4);
      for (let i=0; i<seeds.length; i++) seeds[i] = Math.random();
      gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
      const attribute = gl.getAttribLocation(program, 'aSeed');
      gl.enableVertexAttribArray(attribute);
      gl.vertexAttribPointer(attribute, 4, gl.FLOAT, false, 0, 0);

      const atlas = document.createElement('canvas');
      atlas.width = 512;
      atlas.height = 512;
      const ctx = atlas.getContext('2d');
      if (!ctx) throw new Error('Code glyph atlas could not be created');
      ctx.font = '32px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#fff';
      ctx.shadowColor = 'rgba(255,255,255,.25)';
      ctx.shadowBlur = 2;
      GLYPHS.forEach((text, i) => ctx.fillText(text, (i%8)*64+32, Math.floor(i/8)*64+32, 59));
      texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      uniforms = {};
      for (const name of ['uSize', 'uPointer', 'uTime', 'uDpr', 'uPointerActive', 'uLight', 'uPointMax']) {
        uniforms[name] = gl.getUniformLocation(program, name);
      }
      gl.uniform1i(gl.getUniformLocation(program, 'uAtlas'), 0);
      gl.uniform1f(uniforms.uPointMax, gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1]);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.clearColor(0, 0, 0, 0);
      resize(false);
    }
    function resize(redraw = true) {
      if (!gl || lost || !program) return;
      width = Math.max(1, window.innerWidth);
      height = Math.max(1, window.innerHeight);
      dpr = Math.min(1.5, Math.max(1, window.devicePixelRatio || 1), Math.sqrt((2560*1440)/(width*height)));
      canvas.width = Math.round(width*dpr);
      canvas.height = Math.round(height*dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uniforms.uSize, width, height);
      gl.uniform1f(uniforms.uDpr, dpr);
      gl.uniform1f(uniforms.uLight, light);
      maximum = density(width, height, navigator.deviceMemory, navigator.hardwareConcurrency);
      count = count ? Math.min(count, maximum) : maximum;
      targetCount = count;
      if (redraw !== false && enabled && motion.matches && !document.hidden) render();
    }
    function render() {
      gl.uniform2f(uniforms.uPointer, pointerX, pointerY);
      gl.uniform1f(uniforms.uPointerActive, motion.matches ? 0 : pointer);
      gl.uniform1f(uniforms.uTime, elapsed);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.POINTS, 0, Math.round(count));
    }
    function draw(now) {
      frame = 0;
      if (disposed || !enabled || failed || lost || document.hidden || motion.matches) return;
      if (!canvas.isConnected) { dispose(); return; }
      const delta = previous ? now-previous : 16.7;
      previous = now;
      const seconds = Math.min(delta/1000, .05);
      elapsed += seconds;
      const ease = 1-Math.exp(-seconds*2.4);
      pointerX += (targetX-pointerX)*ease;
      pointerY += (targetY-pointerY)*ease;
      pointer += (targetPointer-pointer)*ease;
      average += (delta-average)*.025;
      if (++sampled >= 240) {
        targetCount = adaptDensity(targetCount, maximum, average);
        sampled = 0;
      }
      count += (targetCount-count)*Math.min(seconds*.8, 1);
      render();
      frame = requestAnimationFrame(draw);
    }
    function wake() {
      pause();
      if (!enabled || disposed || failed || lost || document.hidden) return;
      if (motion.matches) render();
      else frame = requestAnimationFrame(draw);
    }
    function setEnabled(value, persist = true) {
      if (disposed || failed) return false;
      enabled = !!value;
      if (enabled && !gl) {
        try { build(); } catch (error) { release(); warn(error); return false; }
      }
      if (!enabled && gl) {
        release();
        gl = null;
        canvas.width = canvas.height = 1;
      }
      canvas.hidden = !enabled;
      if (persist) {
        try { localStorage.setItem('snfx-coderain', String(enabled)); }
        catch (error) { console.warn('[Code Rain] Preference could not be saved:', error); }
      }
      syncButton();
      wake();
      return enabled;
    }
    function toggle() { setEnabled(!enabled); }
    function theme(event) {
      light = (event?.detail || document.documentElement.getAttribute('data-theme')) === 'light' ? 1 : 0;
      if (gl && program && !lost && !failed) gl.uniform1f(uniforms.uLight, light);
      if (enabled && gl && !lost && !failed && !document.hidden && motion.matches) render();
    }
    function move(event) {
      if (!enabled || motion.matches || event.pointerType === 'touch') return;
      targetX = event.clientX/width;
      targetY = event.clientY/height;
      targetPointer = 1;
    }
    function leave(event) { if (!event.relatedTarget) targetPointer = 0; }
    function motionChanged() { syncButton(); wake(); }
    function contextLost(event) {
      event.preventDefault();
      lost = true;
      pause();
      canvas.hidden = true;
      button.title = 'Code Rain paused: graphics context lost';
      console.warn('[Code Rain] Graphics context lost; waiting for restoration');
    }
    function contextRestored() {
      lost = false;
      program = buffer = texture = null;
      if (!enabled) { gl = null; return; }
      try { build(); } catch (error) { release(); warn(error); return; }
      canvas.hidden = !enabled;
      syncButton();
      wake();
    }
    function pageHide(event) { if (event.persisted) pause(); else dispose(); }
    function dispose() {
      if (disposed) return;
      disposed = true;
      pause();
      release();
      button.removeEventListener('click', toggle);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerout', leave);
      window.removeEventListener('blur', leave);
      window.removeEventListener('snfx-theme-change', theme);
      window.removeEventListener('pagehide', pageHide);
      window.removeEventListener('pageshow', wake);
      document.removeEventListener('visibilitychange', wake);
      motion.removeEventListener('change', motionChanged);
      canvas.removeEventListener('webglcontextlost', contextLost);
      canvas.removeEventListener('webglcontextrestored', contextRestored);
      canvas.remove();
      button.classList.remove('active');
      button.setAttribute('aria-pressed', 'false');
      delete button.codeRain;
    }
    button.addEventListener('click', toggle);
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('pointerout', leave, { passive: true });
    window.addEventListener('blur', leave);
    window.addEventListener('snfx-theme-change', theme);
    window.addEventListener('pagehide', pageHide);
    window.addEventListener('pageshow', wake);
    document.addEventListener('visibilitychange', wake);
    motion.addEventListener('change', motionChanged);
    canvas.addEventListener('webglcontextlost', contextLost);
    canvas.addEventListener('webglcontextrestored', contextRestored);
    theme();
    const api = { setEnabled, dispose, get enabled() { return enabled && !failed; } };
    button.codeRain = api;
    let stored;
    try { stored = localStorage.getItem('snfx-coderain'); }
    catch (error) { console.warn('[Code Rain] Preference could not be read:', error); }
    setEnabled(stored === 'true' || (stored !== 'false' && defaultEnabled), false);
    return api;
  }

  const api = { init, density, adaptDensity };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SNFXCodeRain = api;
})();
