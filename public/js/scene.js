// ============================================
// SNFX — Photorealistic Arctic Fox + Digital Spine
// Three.js — GLB/GLTF with fur shader, breathing,
// emissive eyes, volumetric backlight
// ============================================

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { GPUComputationRenderer } from 'three/addons/misc/GPUComputationRenderer.js';
// FoxHead procedural image removed — models only

// ---- MOBILE DETECTION ----
const isMobile = /Android|iPhone|iPad|iPod|webOS/i.test(navigator.userAgent)
  || (window.innerWidth < 768 && 'ontouchstart' in window);
const isAdminPage = window.location.pathname.startsWith('/admin');
const ENABLE_GPU_REACTIVE_PARTICLES = false;
const pixelRatio = isMobile ? 1 : Math.min(window.devicePixelRatio, 2);
const SPINE_ORIGIN = new THREE.Vector3(0, 2, -4);

// ---- ACCESSIBILITY: Reduced motion preference ----
const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---- WEBGL CAPABILITY CHECK ----
const webglCanvas = document.createElement('canvas');
const gl = webglCanvas.getContext('webgl2') || webglCanvas.getContext('webgl');
const hasWebGL = !!gl;
const hasFloat = hasWebGL && (gl.getExtension('OES_texture_float') || gl instanceof WebGL2RenderingContext);
const lowPowerProfile = (window.devicePixelRatio || 1) < 1.1;
const SCENE_CONFIG = {
  lowPowerMode: lowPowerProfile,
  enableAbstractBackground: true,
  scroll: {
    damping: lowPowerProfile ? 0.08 : 0.12,
  },
  postProcessing: {
    bloom: true,
    vignette: true,
    rgbShift: true,
    grain: true,
    colorCorrection: true,
  },
  profile: lowPowerProfile ? 'low-power' : 'full',
};
webglCanvas.remove?.();

if (!hasWebGL) {
  const c = document.getElementById('webgl');
  if (c) c.style.display = 'none';
  document.body.classList.add('no-webgl');
  // Bail — rest of module requires WebGL
  throw new Error('[scene] WebGL not available');
}

// ---- Custom post-processing shaders ----

const ChromaticAberrationShader = {
  uniforms: {
    tDiffuse: { value: null },
    uOffset: { value: 0.002 },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }
  `,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform float uOffset;
    varying vec2 vUv;
    void main() {
      vec2 dir = vUv - 0.5;
      float d = length(dir) * uOffset;
      vec2 offset = dir * d;
      float r = texture2D(tDiffuse, vUv + offset).r;
      float g = texture2D(tDiffuse, vUv).g;
      float b = texture2D(tDiffuse, vUv - offset).b;
      float a = texture2D(tDiffuse, vUv).a;
      gl_FragColor = vec4(r, g, b, a);
    }
  `,
};

const VignetteShader = {
  uniforms: {
    tDiffuse: { value: null },
    uDarkness: { value: 1.2 },
    uOffset: { value: 1.0 },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }
  `,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform float uDarkness;
    uniform float uOffset;
    varying vec2 vUv;
    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      float dist = distance(vUv, vec2(0.5));
      float vig = smoothstep(0.8 * uOffset, 0.4 * uOffset, dist);
      texel.rgb *= mix(1.0 - uDarkness * 0.5, 1.0, vig);
      gl_FragColor = texel;
    }
  `,
};

const FilmGrainShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uIntensity: { value: 0.08 },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }
  `,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uIntensity;
    varying vec2 vUv;
    float rand(vec2 co) { return fract(sin(dot(co, vec2(12.9898,78.233))) * 43758.5453); }
    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      float noise = (rand(vUv * uTime) - 0.5) * uIntensity;
      texel.rgb += noise;
      gl_FragColor = texel;
    }
  `,
};

const ColorCorrectionShader = {
  uniforms: {
    tDiffuse: { value: null },
    uPowRGB: { value: new THREE.Vector3(1.0, 1.0, 0.95) },   // slight blue push
    uMulRGB: { value: new THREE.Vector3(0.92, 0.97, 1.08) },  // cool arctic tones
    uAddRGB: { value: new THREE.Vector3(0.0, 0.01, 0.03) },   // subtle blue lift in shadows
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }
  `,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform vec3 uPowRGB;
    uniform vec3 uMulRGB;
    uniform vec3 uAddRGB;
    varying vec2 vUv;
    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      texel.rgb = uMulRGB * pow(texel.rgb, uPowRGB) + uAddRGB;
      gl_FragColor = texel;
    }
  `,
};

// ---- RENDERER ----
const canvas = document.getElementById('webgl');

function renderViewportSize() {
  const rootZoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom);
  const rootScale = Number.isFinite(rootZoom) && rootZoom > 0 ? rootZoom : 1;
  let transformScaleX = 1;
  let transformScaleY = 1;
  const transform = getComputedStyle(canvas).transform;
  if (transform && transform !== 'none') {
    const matrix = new DOMMatrixReadOnly(transform);
    transformScaleX = Math.hypot(matrix.a, matrix.b) || 1;
    transformScaleY = Math.hypot(matrix.c, matrix.d) || 1;
  }
  return {
    width: Math.round(window.innerWidth / (rootScale * transformScaleX)),
    height: Math.round(window.innerHeight / (rootScale * transformScaleY)),
  };
}

let contextLost = false;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
renderer.setPixelRatio(pixelRatio);
const initialRenderViewport = renderViewportSize();
renderer.setSize(initialRenderViewport.width, initialRenderViewport.height, false);
renderer.setClearColor(0x050508);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.4;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

// ---- CONTEXT LOSS HANDLING ----
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  contextLost = true;
  console.warn('[scene] WebGL context lost');
});
canvas.addEventListener('webglcontextrestored', () => {
  contextLost = false;
  console.info('[scene] WebGL context restored');
});

// Live theme switching support
let modelGlow = null;
let modelVapor = null;
let appliedSceneTheme = null;

function documentSceneTheme() {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

function ensureModelEffects() {
  if (!fox) return;

  // Organic atmospheric glow — fragment noise, no vertex displacement
  if (!modelGlow) {
    modelGlow = new THREE.Group();

    const glowVert = `
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying vec3 vObjPos;
      void main() {
        vObjPos = position;
        vNormal = normalize(normalMatrix * normal);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `;

    const glowFrag = `
      uniform float uTime;
      uniform vec3 uColor;
      uniform float uIntensity;
      uniform float uFresnelPow;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying vec3 vObjPos;

      // 3D simplex noise
      vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
      vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
      vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
      vec4 tci(vec4 r){return 1.79284291400159-0.85373472095314*r;}
      float snoise(vec3 v){
        const vec2 C=vec2(1.0/6.0,1.0/3.0);
        const vec4 D=vec4(0,0.5,1,2);
        vec3 i=floor(v+dot(v,C.yyy));
        vec3 x0=v-i+dot(i,C.xxx);
        vec3 g=step(x0.yzx,x0.xyz);
        vec3 l=1.0-g;
        vec3 i1=min(g,l.zxy);
        vec3 i2=max(g,l.zxy);
        vec3 x1=x0-i1+C.xxx;
        vec3 x2=x0-i2+C.yyy;
        vec3 x3=x0-D.yyy;
        i=mod289(i);
        vec4 p=permute(permute(permute(
          i.z+vec4(0,i1.z,i2.z,1))+i.y+vec4(0,i1.y,i2.y,1))+i.x+vec4(0,i1.x,i2.x,1));
        float n_=0.142857142857;
        vec3 ns=n_*D.wyz-D.xzx;
        vec4 j=p-49.0*floor(p*ns.z*ns.z);
        vec4 x_=floor(j*ns.z);
        vec4 y_=floor(j-7.0*x_);
        vec4 ox=x_*ns.x+ns.yyyy;
        vec4 oy=y_*ns.x+ns.yyyy;
        vec4 h=1.0-abs(ox)-abs(oy);
        vec4 b0=vec4(ox.xy,oy.xy);
        vec4 b1=vec4(ox.zw,oy.zw);
        vec4 s0=floor(b0)*2.0+1.0;
        vec4 s1=floor(b1)*2.0+1.0;
        vec4 sh=-step(h,vec4(0));
        vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;
        vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
        vec3 p0=vec3(a0.xy,h.x);
        vec3 p1=vec3(a0.zw,h.y);
        vec3 p2=vec3(a1.xy,h.z);
        vec3 p3=vec3(a1.zw,h.w);
        vec4 norm=tci(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
        p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
        vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0);
        m=m*m;
        return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
      }

      void main() {
        float fresnel = 1.0 - max(dot(vNormal, vViewDir), 0.0);
        fresnel = pow(fresnel, uFresnelPow);

        // Multi-octave 3D noise using object position for organic shape
        vec3 nPos = vObjPos * 0.12;
        float n1 = snoise(nPos + vec3(uTime * 0.08, 0.0, uTime * 0.05));
        float n2 = snoise(nPos * 2.1 - vec3(0.0, uTime * 0.12, uTime * 0.06));
        float n3 = snoise(nPos * 0.5 + vec3(uTime * 0.03, uTime * 0.04, 0.0));
        float noise = n1 * 0.5 + n2 * 0.25 + n3 * 0.25;

        // Create wispy tendrils: noise carves away parts of the fresnel
        float wispy = fresnel * (0.6 + noise * 0.8);
        wispy = smoothstep(0.05, 0.6, wispy);

        // Add vertical bias — glow rises upward slightly
        float yBias = smoothstep(-0.8, 0.5, vObjPos.y / 18.0) * 0.3 + 0.7;
        wispy *= yBias;

        // Slow organic pulse
        float pulse = 0.85 + sin(uTime * 0.6 + noise * 4.0) * 0.15;
        float alpha = wispy * uIntensity * pulse;

        // Slight color variation across the glow
        vec3 col = uColor + vec3(noise * 0.08, noise * 0.05, -noise * 0.03);

        gl_FragColor = vec4(col, alpha);
      }
    `;

    // Inner layer — conforms closer to model, more intense
    const innerGeo = new THREE.IcosahedronGeometry(15, 5);
    const innerMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uColor: { value: new THREE.Color(1, 1, 1) },
        uIntensity: { value: 0.25 },
        uFresnelPow: { value: 2.2 },
      },
      vertexShader: glowVert,
      fragmentShader: glowFrag,
      transparent: true,
      side: THREE.BackSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    modelGlow.add(new THREE.Mesh(innerGeo, innerMat));

    // Outer layer — wider, more diffuse atmosphere
    const outerGeo = new THREE.IcosahedronGeometry(24, 5);
    const outerMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uColor: { value: new THREE.Color(1, 1, 1) },
        uIntensity: { value: 0.1 },
        uFresnelPow: { value: 1.5 },
      },
      vertexShader: glowVert,
      fragmentShader: glowFrag,
      transparent: true,
      side: THREE.BackSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    modelGlow.add(new THREE.Mesh(outerGeo, outerMat));

    // Push glow behind the fox so it doesn't wash over the ear tips
    modelGlow.position.z = -8;
    fox.group.add(modelGlow);
  }

  // Wispy vapor cloud (multiple soft transparent planes orbiting)
  if (!modelVapor) {
    modelVapor = new THREE.Group();

    // Procedural soft cloud texture
    const c = document.createElement('canvas');
    c.width = 128; c.height = 128;
    const cx = c.getContext('2d');
    const g = cx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, 'rgba(150, 140, 255, 0.5)');
    g.addColorStop(0.3, 'rgba(100, 120, 200, 0.2)');
    g.addColorStop(0.6, 'rgba(80, 100, 180, 0.05)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    cx.fillStyle = g;
    cx.fillRect(0, 0, 128, 128);
    const vaporTex = new THREE.CanvasTexture(c);

    const vaporMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: vaporTex },
        uTime: { value: 0 },
        uOpacity: { value: 0.06 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        uniform float uTime;
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          vec4 tex = texture2D(uMap, vUv);
          float dist = length(vUv - 0.5) * 2.0;
          float soft = exp(-dist * dist * 1.5);
          float drift = sin(uTime * 0.3 + vUv.x * 3.0) * 0.3 + 0.7;
          gl_FragColor = vec4(tex.rgb, tex.a * soft * uOpacity * drift);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    // Create several vapor wisps at different orbits
    for (let i = 0; i < 8; i++) {
      const plane = new THREE.Mesh(
        new THREE.PlaneGeometry(14 + Math.random() * 10, 10 + Math.random() * 8),
        vaporMat.clone()
      );
      plane.material.uniforms = {
        uMap: { value: vaporTex },
        uTime: { value: 0 },
        uOpacity: { value: 0.06 },
      };
      const angle = (i / 8) * Math.PI * 2;
      const radius = 10 + Math.random() * 6;
      plane.position.set(
        Math.cos(angle) * radius,
        (Math.random() - 0.5) * 15,
        Math.sin(angle) * radius
      );
      plane.rotation.y = angle + Math.PI / 2;
      plane.rotation.x = (Math.random() - 0.5) * 0.4;
      plane.userData.angle = angle;
      plane.userData.radius = radius;
      plane.userData.speed = 0.02 + Math.random() * 0.03;
      plane.userData.yBase = plane.position.y;
      modelVapor.add(plane);
    }

    fox.group.add(modelVapor);
  }
}

function setThemeEffects(theme) {
  theme = theme === 'light' ? 'light' : 'dark';
  appliedSceneTheme = theme;
  ensureModelEffects();

  if (theme === 'light') {
    renderer.setClearColor(0xdce3ed);
    scene.fog = new THREE.FogExp2(0xdce3ed, 0.0025);
    renderer.toneMappingExposure = 1.08;
    bloom.strength = isMobile ? 0.08 : 0.14;
    // Cool restrained rim glow keeps the model separate from the pale scene.
    if (modelGlow) {
      modelGlow.children.forEach((m) => {
        m.material.uniforms.uColor.value.setRGB(0.28, 0.36, 0.72);
        m.material.uniforms.uIntensity.value = m === modelGlow.children[0] ? 0.09 : 0.035;
      });
      modelGlow.visible = true;
    }
    // Hide vapor in light mode
    if (modelVapor) modelVapor.visible = false;
  } else {
    renderer.setClearColor(0x050508);
    scene.fog = new THREE.FogExp2(0x050508, 0.003);
    renderer.toneMappingExposure = 1.4;
    bloom.strength = isMobile ? 0.2 : 0.35;
    // Soft organic glow in dark
    if (modelGlow) {
      modelGlow.children.forEach((m) => {
        m.material.uniforms.uColor.value.setRGB(0.35, 0.32, 0.9);
        m.material.uniforms.uIntensity.value = m === modelGlow.children[0] ? 0.08 : 0.04;
      });
      modelGlow.visible = true;
    }
    // Soft vapor wisps in dark
    if (modelVapor) modelVapor.visible = true;
  }
}

function reconcileSceneTheme() {
  const authoritativeTheme = documentSceneTheme();
  if (authoritativeTheme === appliedSceneTheme) return false;
  setThemeEffects(authoritativeTheme);
  return true;
}

function renderReducedMotionThemeFrame() {
  if (prefersReducedMotion && sceneInitialized) composer.render();
}

window.addEventListener('snfx-theme-change', () => {
  if (reconcileSceneTheme()) renderReducedMotionThemeFrame();
});

// ---- SCENE ----
const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x050508, 0.004);

// ---- CAMERA — starts at 1.5m (150 units), dolly-in to 100 on load ----
const camera = new THREE.PerspectiveCamera(
  55,
  initialRenderViewport.width / initialRenderViewport.height,
  0.1,
  500,
);
camera.position.set(0, 10, 75); // closer starting distance

function applyResponsiveHeroComposition() {
  if (!fox) return;
  const width = window.innerWidth;
  fox.group.position.x = width <= 480 ? 7 : width <= 768 ? 5 : 0;
  fox.group.position.y = width <= 480 ? -4 : width <= 768 ? 0 : 10;
}

function buildProceduralGaiaTree() {
  const group = new THREE.Group();
  const trunkMaterial = new THREE.MeshStandardMaterial({
    color: 0x674b2f, roughness: 0.82, metalness: 0.02,
    emissive: 0x183c2a, emissiveIntensity: 0.32,
  });
  const rootMaterial = new THREE.MeshBasicMaterial({
    color: 0x9be86b, transparent: true, opacity: 0.42,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const leafMaterials = [
    new THREE.MeshStandardMaterial({ color: 0x347b4b, roughness: 0.7, emissive: 0x153b25, emissiveIntensity: 0.55 }),
    new THREE.MeshStandardMaterial({ color: 0x83bd4d, roughness: 0.66, emissive: 0x314b16, emissiveIntensity: 0.68 }),
    new THREE.MeshStandardMaterial({ color: 0xb5df62, roughness: 0.64, emissive: 0x4a5e1b, emissiveIntensity: 0.78 }),
  ];
  const branch = (points, radius, material) => {
    const curve = new THREE.CatmullRomCurve3(points.map(point => new THREE.Vector3(...point)));
    const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 18, radius, 8, false), material);
    group.add(mesh);
  };

  branch([[0, -18, 0], [-1, -8, 0], [0.5, 2, 0], [0, 15, 0]], 1.35, trunkMaterial);
  [
    [[0, 3, 0], [-4, 9, 0], [-11, 15, -1], [-16, 19, -2]],
    [[0, 5, 0], [4, 10, 1], [10, 15, 1], [16, 18, 2]],
    [[0, 9, 0], [-2, 14, 2], [-7, 19, 3], [-11, 23, 4]],
    [[1, 10, 0], [2, 15, -2], [8, 20, -3], [12, 23, -3]],
  ].forEach((points, index) => branch(points, index < 2 ? 0.58 : 0.42, trunkMaterial));

  const leafGeometry = new THREE.SphereGeometry(1, 16, 12);
  const canopy = [
    [-15, 19, -3, 6.5, 4.3, 4.4], [-9, 23, 1, 6, 4.2, 4.8],
    [-2, 21, -3, 7.5, 5, 5.1], [6, 22, 2, 7.5, 4.7, 5],
    [14, 19, 0, 6.5, 4, 4.3], [-12, 27, 0, 5.5, 3.8, 4.4],
    [-4, 29, 1, 6.2, 4.3, 4.6], [5, 29, -1, 6.8, 4.1, 4.8],
    [12, 26, 0, 5.5, 3.8, 4.1], [0, 17, 3, 7, 4.5, 4.4],
  ];
  canopy.forEach(([x, y, z, sx, sy, sz], index) => {
    const leaf = new THREE.Mesh(leafGeometry, leafMaterials[index % leafMaterials.length]);
    leaf.position.set(x, y, z);
    leaf.scale.set(sx, sy, sz);
    group.add(leaf);
  });

  for (let index = 0; index < 7; index += 1) {
    const side = index % 2 ? 1 : -1;
    const distance = 4 + Math.floor(index / 2) * 3.4;
    branch([[0, -15.5, 0], [side * distance * 0.4, -18, 1.4], [side * distance, -19, 2.6]], 0.12, rootMaterial);
  }

  for (let index = 0; index < 3; index += 1) {
    const shaft = new THREE.Mesh(
      new THREE.ConeGeometry(7 + index * 2, 34, 16, 1, true),
      new THREE.MeshBasicMaterial({
        color: index % 2 ? 0xcaf477 : 0xf4e3a0,
        transparent: true, opacity: 0.055, side: THREE.DoubleSide, depthWrite: false,
      }),
    );
    shaft.position.set(-9 + index * 9, 27, -8);
    shaft.rotation.z = (index - 1) * 0.12;
    group.add(shaft);
  }

  const pollenPositions = new Float32Array(210 * 3);
  for (let index = 0; index < 210; index += 1) {
    pollenPositions[index * 3] = (Math.random() - 0.5) * 56;
    pollenPositions[index * 3 + 1] = Math.random() * 52 - 10;
    pollenPositions[index * 3 + 2] = (Math.random() - 0.5) * 32;
  }
  const pollenGeometry = new THREE.BufferGeometry();
  pollenGeometry.setAttribute('position', new THREE.BufferAttribute(pollenPositions, 3));
  const pollen = new THREE.Points(pollenGeometry, new THREE.PointsMaterial({
    color: 0xd6ff8a, size: 0.8, transparent: true, opacity: 0.72,
    blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  pollen.name = 'gaia-pollen';
  group.add(pollen);
  group.position.set(0, -3, -6);
  group.scale.setScalar(window.innerWidth <= 768 ? 0.78 : 1);
  return group;
}

// ---- POST-PROCESSING ----
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));

// Bloom (subtle, reduced on mobile)
const bloom = new UnrealBloomPass(
  new THREE.Vector2(initialRenderViewport.width, initialRenderViewport.height),
  isMobile ? 0.2 : 0.35, 0.2, isMobile ? 0.95 : 0.9
);
composer.addPass(bloom);
bloom.enabled = SCENE_CONFIG.postProcessing.bloom && !SCENE_CONFIG.lowPowerMode;

// Chromatic aberration (skip on mobile)
let chromaPass;
if (!isMobile) {
  chromaPass = new ShaderPass(ChromaticAberrationShader);
  chromaPass.uniforms.uOffset.value = 0.003;
  composer.addPass(chromaPass);
  chromaPass.enabled = SCENE_CONFIG.postProcessing.rgbShift && !SCENE_CONFIG.lowPowerMode;
}

// Color correction (cool arctic tones)
const colorPass = new ShaderPass(ColorCorrectionShader);
composer.addPass(colorPass);
colorPass.enabled = SCENE_CONFIG.postProcessing.colorCorrection;

// Film grain (lighter on mobile)
const filmPass = new ShaderPass(FilmGrainShader);
filmPass.uniforms.uIntensity.value = isMobile ? 0.04 : 0.08;
composer.addPass(filmPass);
filmPass.enabled = SCENE_CONFIG.postProcessing.grain && !SCENE_CONFIG.lowPowerMode;

// Vignette (last, before screen)
const vignettePass = new ShaderPass(VignetteShader);
vignettePass.uniforms.uDarkness.value = 1.3;
vignettePass.uniforms.uOffset.value = 1.0;
composer.addPass(vignettePass);
vignettePass.enabled = SCENE_CONFIG.postProcessing.vignette;

// ---- MOUSE ----
const mouse = { x: 0, y: 0, sx: 0, sy: 0 };
// --- PERFORMANCE: Throttled mousemove to reduce event processing ---
let mouseMoveRaf = 0;
document.addEventListener('mousemove', (e) => {
  if (mouseMoveRaf) return;
  mouseMoveRaf = 1;
  mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
  mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
  mouseMoveRaf = 0;
});

// ---- LIGHTS ----
scene.add(new THREE.AmbientLight(0x223344, 0.6));

const keyLight = new THREE.DirectionalLight(0xddeeff, 2.0);
keyLight.position.set(40, 60, 80);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(1024, 1024);
scene.add(keyLight);

const fillLight = new THREE.PointLight(0x6c63ff, 1.5, 200);
fillLight.position.set(-60, 20, 40);
scene.add(fillLight);

const rimLight = new THREE.PointLight(0x00d4aa, 2, 200);
rimLight.position.set(0, -20, -60);
scene.add(rimLight);

// ---- FUR SHADER (noise-based micro-movement) ----
const furVertexShader = `
  uniform float uTime;
  uniform float uBreath;
  varying vec3 vNormal;
  varying vec3 vPosition;
  varying vec2 vUv;

  // Simplex noise
  vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec4 permute(vec4 x) { return mod289(((x*34.0)+1.0)*x); }
  vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

  float snoise(vec3 v) {
    const vec2 C = vec2(1.0/6.0, 1.0/3.0);
    const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
    vec3 i = floor(v + dot(v, C.yyy));
    vec3 x0 = v - i + dot(i, C.xxx);
    vec3 g = step(x0.yzx, x0.xyz);
    vec3 l = 1.0 - g;
    vec3 i1 = min(g.xyz, l.zxy);
    vec3 i2 = max(g.xyz, l.zxy);
    vec3 x1 = x0 - i1 + C.xxx;
    vec3 x2 = x0 - i2 + C.yyy;
    vec3 x3 = x0 - D.yyy;
    i = mod289(i);
    vec4 p = permute(permute(permute(
      i.z + vec4(0.0, i1.z, i2.z, 1.0))
      + i.y + vec4(0.0, i1.y, i2.y, 1.0))
      + i.x + vec4(0.0, i1.x, i2.x, 1.0));
    float n_ = 0.142857142857;
    vec3 ns = n_ * D.wyz - D.xzx;
    vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
    vec4 x_ = floor(j * ns.z);
    vec4 y_ = floor(j - 7.0 * x_);
    vec4 x = x_ * ns.x + ns.yyyy;
    vec4 y = y_ * ns.x + ns.yyyy;
    vec4 h = 1.0 - abs(x) - abs(y);
    vec4 b0 = vec4(x.xy, y.xy);
    vec4 b1 = vec4(x.zw, y.zw);
    vec4 s0 = floor(b0)*2.0 + 1.0;
    vec4 s1 = floor(b1)*2.0 + 1.0;
    vec4 sh = -step(h, vec4(0.0));
    vec4 a0 = b0.xzyw + s0.xzyw*sh.xxyy;
    vec4 a1 = b1.xzyw + s1.xzyw*sh.zzww;
    vec3 p0 = vec3(a0.xy, h.x);
    vec3 p1 = vec3(a0.zw, h.y);
    vec3 p2 = vec3(a1.xy, h.z);
    vec3 p3 = vec3(a1.zw, h.w);
    vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));
    p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
    vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
    m = m * m;
    return 42.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
  }

  void main() {
    vNormal = normalize(normalMatrix * normal);
    vUv = uv;

    vec3 pos = position;

    // Fur micro-movement (noise displacement along normals)
    float furNoise = snoise(pos * 0.8 + uTime * 0.5) * 0.3;
    float furNoise2 = snoise(pos * 2.0 + uTime * 1.2) * 0.1;
    pos += normal * (furNoise + furNoise2);

    // Breathing — subtle scale oscillation on Y
    pos.y *= 1.0 + uBreath * 0.015;
    pos.x *= 1.0 + uBreath * 0.005;
    pos.z *= 1.0 + uBreath * 0.008;

    vPosition = (modelMatrix * vec4(pos, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const furFragmentShader = `
  uniform float uTime;
  uniform vec3 uColor;
  uniform vec3 uColorTip;
  varying vec3 vNormal;
  varying vec3 vPosition;
  varying vec2 vUv;

  void main() {
    // Arctic fox base color - white with subtle blue/grey undertones
    vec3 baseColor = mix(uColor, uColorTip, vUv.y * 0.5 + 0.5);

    // Rim lighting for depth
    vec3 viewDir = normalize(cameraPosition - vPosition);
    float rim = 1.0 - max(dot(viewDir, vNormal), 0.0);
    rim = pow(rim, 3.0) * 0.8;

    // Subsurface scattering approximation
    float sss = pow(max(dot(vNormal, normalize(vec3(0.3, 0.5, 1.0))), 0.0), 2.0) * 0.3;

    vec3 color = baseColor * 0.7;
    color += vec3(0.3, 0.5, 0.9) * rim * 0.5;  // Blue rim (subtle)
    color += vec3(0.8, 0.7, 0.6) * sss * 0.4;  // Warm SSS (subtle)

    // Specular highlights for fur sheen
    vec3 lightDir = normalize(vec3(40.0, 60.0, 80.0) - vPosition);
    vec3 halfVec = normalize(lightDir + viewDir);
    float spec = pow(max(dot(vNormal, halfVec), 0.0), 120.0) * 0.3;
    color += vec3(1.0) * spec;

    // Clamp to prevent bloom blowout
    color = min(color, vec3(1.0));

    gl_FragColor = vec4(color, 1.0);
  }
`;

// ---- ARCTIC FOX ----
class ArcticFox {
  constructor() {
    this.group = new THREE.Group();
    this.breathPhase = 0;
    this.loaded = false;

    // Fur material uniforms
    this.furUniforms = {
      uTime: { value: 0 },
      uBreath: { value: 0 },
      uColor: { value: new THREE.Color(0xf0f4f8) },      // Pristine white
      uColorTip: { value: new THREE.Color(0xc8d8e8) },   // Cool grey tips
    };

    this.furMaterial = new THREE.ShaderMaterial({
      uniforms: this.furUniforms,
      vertexShader: furVertexShader,
      fragmentShader: furFragmentShader,
      side: THREE.DoubleSide,
    });

    // Position centrally
    this.group.position.set(0, 10, 0);
    scene.add(this.group);
  }

  loadModel(filename) {
    const modelPath = `/models/${filename || 'helmet.glb'}`;
    const ext = modelPath.split('.').pop().toLowerCase();
    const gltfLoader = new GLTFLoader();
    const objLoader = new OBJLoader();
    const stlLoader = new STLLoader();

    // `ready` resolves when the model is actually on screen, not when this
    // method returns. The loader screen is gated on it.
    //
    // The bug this fixes: every branch below is an un-awaited callback, so
    // loadModel() returned immediately and the caller reported 'MODEL READY'
    // while several megabytes were still in flight (the live model, fox.glb,
    // is 8.5 MB). The loader then hid on a fixed 400 ms timer, so the fox
    // popped into an already-visible page.
    //
    // It resolves rather than rejects on failure: a missing model is not a
    // reason to trap the user behind a loading screen forever.
    this.ready = new Promise((resolve) => {
      const onError = (err) => {
        console.warn('Failed to load model:', modelPath, err);
        resolve();
      };
      const done = (obj) => {
        try { this.applyLoadedModel(obj); } finally { resolve(); }
      };

      if (ext === 'glb' || ext === 'gltf') {
        gltfLoader.load(modelPath, (gltf) => done(gltf.scene), undefined, onError);
      } else if (ext === 'obj') {
        objLoader.load(modelPath, (obj) => done(obj), undefined, onError);
      } else if (ext === 'stl') {
        stlLoader.load(modelPath, (geo) => {
          geo.computeVertexNormals();
          const wrapper = new THREE.Group();
          wrapper.add(new THREE.Mesh(geo, this.furMaterial));
          done(wrapper);
        }, undefined, onError);
      } else {
        // Unknown extension: nothing will ever load, so do not hold the loader.
        resolve();
      }
    });
    return this.ready;
  }

  applyLoadedModel(model) {
    const eyeCandidates = [];
    const allMeshes = [];
    model.traverse((child) => {
      if (child.isMesh) {
        // Keep the model's original materials — just enable shadows
        child.castShadow = true;
        child.receiveShadow = true;
        // Enhance existing materials slightly
        if (child.material) {
          child.material.needsUpdate = true;
        }

        // Detect eye meshes by name
        const name = (child.name || '').toLowerCase();
        if (name.includes('eye') || name.includes('iris') || name.includes('pupil')) {
          eyeCandidates.push(child);
        }
      }
    });

    // Set up glowing eyes — find eye meshes and add emissive glow + point lights
    if (eyeCandidates.length > 0 && this.glowingEyesEnabled !== false) {
      this.setupGlowingEyes(eyeCandidates, model);
    }

    // Compute pre-scale bounding box for eye position estimation
    const preScaleBox = new THREE.Box3().setFromObject(model);
    const preScaleSize = preScaleBox.getSize(new THREE.Vector3());
    const preScaleCenter = preScaleBox.getCenter(new THREE.Vector3());

    // Scale to fit ~30 units
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    const scale = 30 / maxDim;
    model.scale.setScalar(scale);
    model.userData.baseScale = scale;
    const center = box.getCenter(new THREE.Vector3());
    model.position.sub(center.multiplyScalar(scale));

    // Set up eye glow at estimated positions (using pre-scale coordinates)
    if (eyeCandidates.length === 0 && this.glowingEyesEnabled !== false) {
      this.setupEyeGlowAtEstimatedPositions(model, preScaleCenter, preScaleSize);
    }

    this.model = model;
    this.group.add(model);
    this.loaded = true;

    // Apply texture if it was loaded before the model
    if (this.textureMap) this._setTextureOnModel();
  }

  setupGlowingEyes(eyeMeshes, model) {
    // Make eye materials emissive
    const glowColor = new THREE.Color(0x6c63ff);

    eyeMeshes.forEach(mesh => {
      if (mesh.material) {
        const mat = mesh.material.clone();
        mat.emissive = glowColor;
        mat.emissiveIntensity = 5.0;
        mesh.material = mat;
      }
    });

    // Still set up glow lights after scaling
    this.pendingEyeSetup = true;
  }

  setupEyeGlowAtEstimatedPositions(model, center, size) {
    // Use pre-scale coordinates so sprites are in model-local space

    // Eyes: positioned at actual eye socket level on the fox
    const eyeY = center.y + size.y * 0.06;
    const eyeSpread = size.x * 0.13;
    const eyeZ = center.z + size.z * 0.15;

    const glowColor = new THREE.Color(0x44ccff);

    // Create glow texture for sprites
    const glowCanvas = document.createElement('canvas');
    glowCanvas.width = 128;
    glowCanvas.height = 128;
    const gCtx = glowCanvas.getContext('2d');
    const grad = gCtx.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(130, 220, 255, 1)');
    grad.addColorStop(0.1, 'rgba(100, 200, 255, 0.9)');
    grad.addColorStop(0.3, 'rgba(80, 160, 255, 0.5)');
    grad.addColorStop(0.5, 'rgba(108, 99, 255, 0.2)');
    grad.addColorStop(0.8, 'rgba(108, 99, 255, 0.05)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    gCtx.fillStyle = grad;
    gCtx.fillRect(0, 0, 128, 128);
    const glowTex = new THREE.CanvasTexture(glowCanvas);

    const spriteMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: glowColor,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 1.0,
      depthWrite: false,
      depthTest: false,
    });

    // Left eye
    const eyeScale = size.y * 0.18; // proportional to model size
    const eyeLeftSprite = new THREE.Sprite(spriteMat.clone());
    eyeLeftSprite.position.set(-eyeSpread, eyeY, eyeZ);
    eyeLeftSprite.scale.set(eyeScale, eyeScale, 1);
    eyeLeftSprite.renderOrder = 999;
    model.add(eyeLeftSprite);

    const lightDist = size.y * 0.4;
    const eyeLeftLight = new THREE.PointLight(glowColor, 2.0, lightDist, 2);
    eyeLeftLight.position.copy(eyeLeftSprite.position);
    model.add(eyeLeftLight);

    // Right eye
    const eyeRightSprite = new THREE.Sprite(spriteMat.clone());
    eyeRightSprite.position.set(eyeSpread, eyeY, eyeZ);
    eyeRightSprite.scale.set(eyeScale, eyeScale, 1);
    eyeRightSprite.renderOrder = 999;
    model.add(eyeRightSprite);

    const eyeRightLight = new THREE.PointLight(glowColor, 2.0, lightDist, 2);
    eyeRightLight.position.copy(eyeRightSprite.position);
    model.add(eyeRightLight);

    // Store references for pulsing in update()
    this.eyeGlowSprites = [eyeLeftSprite, eyeRightSprite];
    this.eyeGlowLights = [eyeLeftLight, eyeRightLight];
  }

  applyTexture(texturePath) {
    // Same contract as loadModel: `textureReady` resolves when the texture is
    // genuinely applied, so the loader can wait for it instead of guessing.
    // Resolves (never rejects) on failure -- an untextured fox is a far better
    // outcome than a loading screen that never goes away.
    if (!texturePath) {
      this.textureReady = Promise.resolve();
      return this.textureReady;
    }
    this.pendingTexture = texturePath;
    const loader = new THREE.TextureLoader();
    this.textureReady = new Promise((resolve) => {
      loader.load('/images/' + texturePath, (tex) => {
        try {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.wrapS = THREE.ClampToEdgeWrapping;
          tex.wrapT = THREE.ClampToEdgeWrapping;
          tex.minFilter = THREE.LinearMipmapLinearFilter;
          tex.magFilter = THREE.LinearFilter;
          tex.generateMipmaps = true;
          tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
          this.textureMap = tex;
          console.log('[scene] Texture loaded:', texturePath, tex.image.width + 'x' + tex.image.height);
          if (this.model) this._setTextureOnModel();
        } finally {
          resolve();
        }
      }, undefined, (err) => {
        console.warn('[scene] Failed to load texture:', texturePath, err);
        resolve();
      });
    });
    return this.textureReady;
  }

  _setTextureOnModel() {
    if (!this.textureMap || !this.model) return;
    console.log('[scene] Applying texture as matcap to model');
    let applied = 0;
    this.model.traverse((child) => {
      if (child.isMesh) {
        const name = (child.name || '').toLowerCase();
        if (name.includes('eye') || name.includes('iris') || name.includes('pupil')) return;

        // Use MeshMatcapMaterial — maps texture based on surface normals relative to camera
        // This gives a consistent material look regardless of UV quality
        child.material = new THREE.MeshMatcapMaterial({
          matcap: this.textureMap,
          side: THREE.DoubleSide,
          flatShading: false,
        });
        child.material.needsUpdate = true;
        applied++;
      }
    });
    console.log('[scene] Matcap texture applied to', applied, 'meshes');
  }

  update(time) {
    if (!this.loaded) return;

    // Idle breathing
    this.breathPhase += 0.02;
    const breath = Math.sin(this.breathPhase) * 0.8 + Math.sin(this.breathPhase * 0.3) * 0.2;
    this.furUniforms.uBreath.value = breath;
    this.furUniforms.uTime.value = time;

    // Apply breathing as scale to loaded model (not shader-based)
    if (this.model) {
      const s = this.model.userData.baseScale || 1;
      this.model.scale.setScalar(s * (1 + breath * 0.012));
    }

    // Subtle head movement following mouse
    const targetRotY = mouse.sx * 0.3;
    const targetRotX = mouse.sy * 0.15;
    this.group.rotation.y += (targetRotY - this.group.rotation.y) * 0.03;
    this.group.rotation.x += (targetRotX - this.group.rotation.x) * 0.03;

    // Gentle idle sway
    this.group.rotation.y += Math.sin(time * 0.4) * 0.01;
    this.group.rotation.z = Math.sin(time * 0.3) * 0.008;

    // Eye emissive pulse
    if (this.eyeL && this.eyeR) {
      const intensity = 3.0 + Math.sin(time * 2.5) * 1.5;
      const irisMat = this.eyeL.userData.irisMesh?.material;
      if (irisMat) irisMat.emissiveIntensity = intensity;
      const irisMat2 = this.eyeR.userData.irisMesh?.material;
      if (irisMat2) irisMat2.emissiveIntensity = intensity;
      // Eye point lights
      const lightI = 1.5 + Math.sin(time * 2.5) * 1.0;
      if (this.eyeL.userData.eyeLight) this.eyeL.userData.eyeLight.intensity = lightI;
      if (this.eyeR.userData.eyeLight) this.eyeR.userData.eyeLight.intensity = lightI;
    }

    // Eye glow sprites + lights pulse
    if (this.eyeGlowSprites && this.eyeGlowLights) {
      const pulse = 0.7 + Math.sin(time * 2.5) * 0.3;
      for (const sprite of this.eyeGlowSprites) {
        sprite.material.opacity = pulse;
      }
      for (const light of this.eyeGlowLights) {
        light.intensity = 1.5 + Math.sin(time * 2.5) * 0.8;
      }
    }

    // Rotate ambient floating dots
    if (this.ambientDots) {
      this.ambientDots.rotation.y = time * 0.05;
      this.ambientDots.rotation.x = Math.sin(time * 0.2) * 0.02;
    }
  }
}

// ---- VOLUMETRIC BACKLIGHT (soft God-ray effect behind the head) ----
class VolumetricBacklight {
  constructor() {
    this.group = new THREE.Group();

    // ---- Shared noise for all volumetric elements ----
    const noiseChunk = `
      vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
      vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
      vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
      vec4 tci(vec4 r){return 1.79284291400159-0.85373472095314*r;}
      float snoise(vec3 v){
        const vec2 C=vec2(1.0/6.0,1.0/3.0);
        const vec4 D=vec4(0,0.5,1,2);
        vec3 i=floor(v+dot(v,C.yyy));
        vec3 x0=v-i+dot(i,C.xxx);
        vec3 g=step(x0.yzx,x0.xyz);
        vec3 l=1.0-g;
        vec3 i1=min(g,l.zxy);
        vec3 i2=max(g,l.zxy);
        vec3 x1=x0-i1+C.xxx;
        vec3 x2=x0-i2+C.yyy;
        vec3 x3=x0-D.yyy;
        i=mod289(i);
        vec4 p=permute(permute(permute(
          i.z+vec4(0,i1.z,i2.z,1))+i.y+vec4(0,i1.y,i2.y,1))+i.x+vec4(0,i1.x,i2.x,1));
        float n_=0.142857142857;
        vec3 ns=n_*D.wyz-D.xzx;
        vec4 j=p-49.0*floor(p*ns.z*ns.z);
        vec4 x_=floor(j*ns.z);
        vec4 y_=floor(j-7.0*x_);
        vec4 ox=x_*ns.x+ns.yyyy;
        vec4 oy=y_*ns.x+ns.yyyy;
        vec4 h=1.0-abs(ox)-abs(oy);
        vec4 b0=vec4(ox.xy,oy.xy);
        vec4 b1=vec4(ox.zw,oy.zw);
        vec4 s0=floor(b0)*2.0+1.0;
        vec4 s1=floor(b1)*2.0+1.0;
        vec4 sh=-step(h,vec4(0));
        vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;
        vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
        vec3 p0=vec3(a0.xy,h.x);
        vec3 p1=vec3(a0.zw,h.y);
        vec3 p2=vec3(a1.xy,h.z);
        vec3 p3=vec3(a1.zw,h.w);
        vec4 norm=tci(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
        p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
        vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0);
        m=m*m;
        return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
      }
    `;

    // ---- God rays (primary light beams) ----
    const rayGeo = new THREE.CylinderGeometry(1, 28, 55, 64, 1, true);
    const rayMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uColor: { value: new THREE.Color(0xddeeff) },
        uOpacity: { value: 0.07 },
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vObjPos;
        void main() {
          vUv = uv;
          vObjPos = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vUv;
        varying vec3 vObjPos;
        ${noiseChunk}
        void main() {
          // Angle around the cone
          float angle = atan(vObjPos.x, vObjPos.z);

          // Noise-based ray structure — creates irregular light shafts
          float ray1 = snoise(vec3(angle * 3.0, vUv.y * 2.0, uTime * 0.15));
          float ray2 = snoise(vec3(angle * 6.0, vUv.y * 1.5, uTime * 0.08));
          float ray3 = snoise(vec3(angle * 1.5, vUv.y * 0.8 + uTime * 0.05, 0.0));
          float rays = ray1 * 0.5 + ray2 * 0.25 + ray3 * 0.25;
          rays = rays * 0.5 + 0.5; // remap to 0-1

          // Create distinct ray beams — some bright, some dark
          float beams = smoothstep(0.25, 0.7, rays);

          // Radial fade — softer at edges
          float edge = abs(vUv.x - 0.5) * 2.0;
          float radial = 1.0 - edge;
          radial = radial * radial;

          // Vertical — strongest at source (top), fading down with noise
          float vertNoise = snoise(vec3(angle * 2.0, vUv.y * 3.0 + uTime * 0.1, uTime * 0.05)) * 0.15;
          float vertical = smoothstep(0.0, 0.3, vUv.y) * smoothstep(1.0, 0.25, vUv.y + vertNoise);

          // Atmospheric shimmer
          float shimmer = 0.92 + sin(uTime * 0.7 + angle * 3.0) * 0.05
                        + sin(uTime * 1.9 + vUv.y * 5.0) * 0.03;

          float alpha = beams * radial * vertical * uOpacity * shimmer;

          // Warm-to-cool color shift from center to edge
          vec3 col = mix(uColor, uColor * vec3(1.1, 1.0, 0.9), beams);

          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.cone = new THREE.Mesh(rayGeo, rayMat);
    this.cone.position.set(0, 25, -15);
    this.cone.rotation.x = Math.PI * 0.05;
    this.group.add(this.cone);

    // ---- Secondary diffuse fill with scattered light ----
    const fillGeo = new THREE.CylinderGeometry(3, 50, 85, 64, 1, true);
    const fillMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uColor: { value: new THREE.Color(0x8899cc) },
        uOpacity: { value: 0.02 },
      },
      vertexShader: rayMat.vertexShader,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vUv;
        varying vec3 vObjPos;
        ${noiseChunk}
        void main() {
          float angle = atan(vObjPos.x, vObjPos.z);

          // Soft scattered light — lower frequency, more diffuse
          float scatter = snoise(vec3(angle * 2.0, vUv.y * 1.0, uTime * 0.06));
          scatter = scatter * 0.5 + 0.5;
          scatter = smoothstep(0.2, 0.8, scatter);

          float edge = abs(vUv.x - 0.5) * 2.0;
          float radial = 1.0 - edge;
          radial *= radial * radial; // cubic falloff — very soft

          float vertical = smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.3, vUv.y);
          float drift = 0.9 + sin(uTime * 0.5 + angle * 2.0) * 0.1;

          float alpha = scatter * radial * vertical * uOpacity * drift;
          gl_FragColor = vec4(uColor, alpha);
        }
      `,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.fill = new THREE.Mesh(fillGeo, fillMat);
    this.fill.position.set(0, 15, -20);
    this.fill.rotation.x = Math.PI * 0.03;
    this.group.add(this.fill);

    // ---- Solar disc — organic radiant source behind the model ----
    const discGeo = new THREE.CircleGeometry(32, 64);
    const discMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uColor: { value: new THREE.Color(0xbbccee) },
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vObjPos;
        void main() {
          vUv = uv;
          vObjPos = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uColor;
        varying vec2 vUv;
        varying vec3 vObjPos;
        ${noiseChunk}
        void main() {
          vec2 center = vUv - 0.5;
          float dist = length(center) * 2.0;
          float angle = atan(center.y, center.x);

          // Multi-scale noise for organic edge
          vec3 np = vec3(center * 4.0, uTime * 0.08);
          float n1 = snoise(np) * 0.3;
          float n2 = snoise(np * 2.5 + vec3(0, 0, uTime * 0.12)) * 0.15;
          float n3 = snoise(np * 0.6 - vec3(uTime * 0.03, 0, 0)) * 0.2;
          float noise = n1 + n2 + n3;

          // Core glow — bright center fading out with noise-distorted edge
          float core = 1.0 - smoothstep(0.0, 0.6 + noise * 0.15, dist);
          core *= core;

          // Corona — outer irregular halo
          float corona = 1.0 - smoothstep(0.15, 1.0 + noise * 0.2, dist);
          corona *= 0.3;

          // Solar flare tendrils — noise-driven spikes radiating outward
          float flareNoise = snoise(vec3(angle * 4.0 / 3.14159, dist * 3.0, uTime * 0.1));
          float flares = smoothstep(0.3, 0.8, flareNoise) * (1.0 - smoothstep(0.4, 1.1, dist));
          flares *= 0.15;

          float intensity = (core + corona + flares);

          // Gentle breathing
          intensity *= 0.92 + sin(uTime * 0.5) * 0.06 + sin(uTime * 1.3 + noise * 3.0) * 0.02;

          // Warm-cool gradient: core is warmer, edges cooler
          vec3 col = mix(uColor * vec3(1.15, 1.05, 0.95), uColor * vec3(0.85, 0.9, 1.1), dist);

          gl_FragColor = vec4(col, max(intensity * 0.1, 0.0));
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.disc = new THREE.Mesh(discGeo, discMat);
    this.disc.position.set(0, 15, -25);
    this.group.add(this.disc);

    // Rim/back light — softer, warmer
    const backLight = new THREE.PointLight(0x99aadd, 2, 120);
    backLight.position.set(0, 20, -30);
    this.group.add(backLight);

    scene.add(this.group);
  }

  update(time) {
    this.cone.material.uniforms.uTime.value = time;
    this.fill.material.uniforms.uTime.value = time;
    this.disc.material.uniforms.uTime.value = time;
    this.disc.rotation.z = time * 0.01;
  }
}

// ---- NERVOUS SYSTEM ----
class DigitalSpine {
  constructor() {
    this.group = new THREE.Group();
    this.modelLoaded = false;
    this.spineModel = null;
    this.nerveMeshes = [];
    this.pulseUniforms = null;

    // Start directly behind the lower fox head; flow particles and dust share this origin.
    this.group.position.copy(SPINE_ORIGIN);
    // Will be added to fox group in init, not scene root
  }

  loadModel(filename) {
    if (!filename) { this.buildNervousSystem(); return; }

    const modelPath = `/models/${filename}`;
    const ext = filename.split('.').pop().toLowerCase();
    const gltfLoader = new GLTFLoader();

    const onLoaded = (model) => {
      model.traverse((child) => {
        if (child.isMesh) {
          child.castShadow = true;
          child.receiveShadow = true;
          // Ensure materials are visible with scene lighting
          if (child.material) {
            if (child.material.isMeshStandardMaterial || child.material.isMeshPhysicalMaterial) {
              child.material.envMapIntensity = 1.0;
              child.material.needsUpdate = true;
            }
          }
        }
      });

      // Scale to fit ~50 units
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z);
      const scale = 50 / maxDim;
      model.scale.setScalar(scale);

      // Center the model: compute bounds after scaling, then offset to origin
      const scaledBox = new THREE.Box3().setFromObject(model);
      const center = scaledBox.getCenter(new THREE.Vector3());
      model.position.x += -center.x;
      model.position.y += -scaledBox.max.y;
      model.position.z += -center.z;

      // Add a dedicated light for the spine model
      const spineLight = new THREE.PointLight(0xffffff, 3, 80);
      spineLight.position.set(0, -15, 20);
      this.group.add(spineLight);

      this.spineModel = model;
      this.group.add(model);
      this.modelLoaded = true;

      console.log('[SPINE LOADED] meshes=' + (() => { let n=0; model.traverse(c => { if(c.isMesh) n++; }); return n; })());
    };

    const onError = () => this.buildNervousSystem();

    if (ext === 'glb' || ext === 'gltf') {
      gltfLoader.load(modelPath, (gltf) => onLoaded(gltf.scene), undefined, onError);
    } else if (ext === 'obj') {
      new OBJLoader().load(modelPath, onLoaded, undefined, onError);
    } else if (ext === 'stl') {
      new STLLoader().load(modelPath, (geo) => {
        geo.computeVertexNormals();
        const wrapper = new THREE.Group();
        wrapper.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x6c63ff })));
        onLoaded(wrapper);
      }, undefined, onError);
    } else {
      this.buildNervousSystem();
    }
  }

  buildNervousSystem() {
    // Shared pulsating nerve shader
    this.pulseUniforms = {
      uTime: { value: 0 },
      uBrightness: { value: 1.0 },
      uColor1: { value: new THREE.Color(0x6c63ff) },
      uColor2: { value: new THREE.Color(0x00d4aa) },
      uColor3: { value: new THREE.Color(0xff6b9d) },
    };

    const nerveVertexShader = `
      varying vec2 vUv;
      varying float vDepth;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vNormal = normalize(normalMatrix * normal);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewDir = normalize(-mvPos.xyz);
        vDepth = -mvPos.z;
        gl_Position = projectionMatrix * mvPos;
      }
    `;

    const nerveFragmentShader = `
      uniform float uTime;
      uniform float uBrightness;
      uniform vec3 uColor1;
      uniform vec3 uColor2;
      uniform vec3 uColor3;
      varying vec2 vUv;
      varying float vDepth;
      varying vec3 vNormal;
      varying vec3 vViewDir;

      void main() {
        // Pulse wave traveling along the nerve
        float pulse = sin(vUv.x * 30.0 - uTime * 4.0) * 0.5 + 0.5;
        pulse = pow(pulse, 4.0);

        // Secondary slower pulse
        float pulse2 = sin(vUv.x * 12.0 - uTime * 1.5 + 2.0) * 0.5 + 0.5;
        pulse2 = pow(pulse2, 3.0);

        // Tertiary micro-pulse for organic shimmer
        float micro = sin(vUv.x * 80.0 - uTime * 8.0) * 0.5 + 0.5;
        micro = pow(micro, 6.0) * 0.15;

        // Color gradient along the nerve with richer variation
        vec3 col = mix(uColor1, uColor2, vUv.x);
        col = mix(col, uColor3, pulse2 * 0.3);
        // Warm highlight on pulse peaks
        col += vec3(0.15, 0.08, 0.02) * pulse * 0.5;

        // Fresnel rim glow — bright edges when viewed at glancing angles
        float fresnel = 1.0 - max(dot(vNormal, vViewDir), 0.0);
        fresnel = pow(fresnel, 2.5) * 0.6;

        // Base emissive + pulse brightness
        float brightness = 0.2 + pulse * 0.7 + pulse2 * 0.25 + micro + fresnel;

        // Depth fog — fade with distance
        float fog = 1.0 - smoothstep(20.0, 340.0, vDepth);

        // Edge glow (thinner at edges of tube cross-section)
        float edge = 1.0 - abs(vUv.y - 0.5) * 2.0;
        edge = pow(edge, 0.5);

        // Fade top and bottom ends of the strand
        float endFade = smoothstep(0.0, 0.08, vUv.x) * smoothstep(0.0, 0.08, 1.0 - vUv.x);

        float alpha = brightness * fog * edge * endFade;
        gl_FragColor = vec4(col * brightness * 2.0 * uBrightness, alpha * 0.9);
      }
    `;

    // ---- DNA double-helix central spine ----
    const spineLen = 200;  // higher resolution
    const helixRadius = 2.34; // helix radius (+30%)
    const helixTwists = 6.0; // number of full twists
    const spineHeight = 320; // extended to run full page depth

    // Build two helix strands offset by PI
    const strandAPoints = [];
    const strandBPoints = [];
    for (let i = 0; i <= spineLen; i++) {
      const t = i / spineLen;
      const y = -t * spineHeight;
      const angle = t * Math.PI * 2 * helixTwists;
      // Gentle organic drift (+30% scale)
      const drift = Math.sin(t * Math.PI * 2.5) * 1.95 * (1 - t * 0.5);
      const driftZ = Math.cos(t * Math.PI * 1.8) * 1.3 * (1 - t * 0.6);
      strandAPoints.push(new THREE.Vector3(
        Math.cos(angle) * helixRadius + drift,
        y,
        Math.sin(angle) * helixRadius + driftZ
      ));
      strandBPoints.push(new THREE.Vector3(
        Math.cos(angle + Math.PI) * helixRadius + drift,
        y,
        Math.sin(angle + Math.PI) * helixRadius + driftZ
      ));
    }

    const strandACurve = new THREE.CatmullRomCurve3(strandAPoints);
    const strandBCurve = new THREE.CatmullRomCurve3(strandBPoints);
    this.spineCurve = strandACurve; // expose for flow particles
    this.strandBCurve = strandBCurve; // expose strand B too

    const strandRadius = 0.234; // thin organic strands (+30%)
    const tubularSegs = 400;   // high resolution
    const radialSegs = 12;

    // Glow tube shader — soft volumetric outer glow around each strand
    const glowFragShader = `
      uniform float uTime;
      uniform vec3 uColor1;
      uniform vec3 uColor2;
      uniform vec3 uColor3;
      varying vec2 vUv;
      varying float vDepth;
      varying vec3 vNormal;
      varying vec3 vViewDir;

      void main() {
        float pulse = sin(vUv.x * 20.0 - uTime * 3.0) * 0.5 + 0.5;
        pulse = pow(pulse, 2.0);
        vec3 col = mix(uColor1, uColor2, vUv.x) * 1.2;
        float edge = 1.0 - abs(vUv.y - 0.5) * 2.0;
        edge = pow(edge, 0.3);
        float fresnel = 1.0 - max(dot(vNormal, vViewDir), 0.0);
        fresnel = pow(fresnel, 1.5);
        float fog = 1.0 - smoothstep(20.0, 340.0, vDepth);
        float endFade = smoothstep(0.0, 0.08, vUv.x) * smoothstep(0.0, 0.08, 1.0 - vUv.x);
        float alpha = (0.03 + pulse * 0.04 + fresnel * 0.05) * edge * fog * endFade;
        gl_FragColor = vec4(col, alpha);
      }
    `;

    const strandMat = new THREE.ShaderMaterial({
      uniforms: this.pulseUniforms,
      vertexShader: nerveVertexShader,
      fragmentShader: nerveFragmentShader,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const glowMat = new THREE.ShaderMaterial({
      uniforms: this.pulseUniforms,
      vertexShader: nerveVertexShader,
      fragmentShader: glowFragShader,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    // Strand A — core + glow
    const strandAGeo = new THREE.TubeGeometry(strandACurve, tubularSegs, strandRadius, radialSegs, false);
    const strandAMesh = new THREE.Mesh(strandAGeo, strandMat);
    this.nerveMeshes.push(strandAMesh);
    this.group.add(strandAMesh);

    const glowAGeo = new THREE.TubeGeometry(strandACurve, tubularSegs, strandRadius * 4, radialSegs, false);
    const glowAMesh = new THREE.Mesh(glowAGeo, glowMat);
    this.group.add(glowAMesh);

    // Strand B — core + glow
    const strandBGeo = new THREE.TubeGeometry(strandBCurve, tubularSegs, strandRadius, radialSegs, false);
    const strandBMesh = new THREE.Mesh(strandBGeo, strandMat.clone());
    strandBMesh.material.uniforms = this.pulseUniforms;
    this.nerveMeshes.push(strandBMesh);
    this.group.add(strandBMesh);

    const glowBGeo = new THREE.TubeGeometry(strandBCurve, tubularSegs, strandRadius * 4, radialSegs, false);
    const glowBMesh = new THREE.Mesh(glowBGeo, glowMat.clone());
    glowBMesh.material.uniforms = this.pulseUniforms;
    this.group.add(glowBMesh);

    // ---- Cross-rungs connecting the two strands (base pairs) ----
    const rungCount = 80;
    const rungFragShader = `
      uniform float uTime;
      uniform vec3 uColor1;
      uniform vec3 uColor2;
      uniform vec3 uColor3;
      varying vec2 vUv;
      varying float vDepth;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        float pulse = sin(vUv.x * 8.0 - uTime * 3.0) * 0.5 + 0.5;
        pulse = pow(pulse, 3.0);
        vec3 col = mix(uColor2, uColor3, vUv.x);
        float brightness = 0.12 + pulse * 0.55;
        float fog = 1.0 - smoothstep(20.0, 340.0, vDepth);
        float edge = 1.0 - abs(vUv.y - 0.5) * 2.0;
        edge = pow(edge, 0.8);
        float fresnel = 1.0 - max(dot(vNormal, vViewDir), 0.0);
        fresnel = pow(fresnel, 2.0) * 0.3;
        // Fade ends of each rung
        float endFade = smoothstep(0.0, 0.15, vUv.x) * smoothstep(0.0, 0.15, 1.0 - vUv.x);
        float alpha = (brightness + fresnel) * fog * edge * endFade;
        gl_FragColor = vec4(col * brightness * 1.5, alpha * 0.55);
      }
    `;

    const rungMat = new THREE.ShaderMaterial({
      uniforms: this.pulseUniforms,
      vertexShader: nerveVertexShader,
      fragmentShader: rungFragShader,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    // Node (nucleotide) material — glowing spheres at junctions
    const nodeGlowMat = new THREE.ShaderMaterial({
      uniforms: this.pulseUniforms,
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vViewDir;
        varying float vDepth;
        void main() {
          vNormal = normalize(normalMatrix * normal);
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vViewDir = normalize(-mvPos.xyz);
          vDepth = -mvPos.z;
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uColor1;
        uniform vec3 uColor2;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        varying float vDepth;
        void main() {
          float fresnel = 1.0 - max(dot(vNormal, vViewDir), 0.0);
          fresnel = pow(fresnel, 1.8);
          float pulse = sin(uTime * 3.0) * 0.5 + 0.5;
          vec3 col = mix(uColor1, uColor2, fresnel);
          float brightness = 0.3 + fresnel * 0.6 + pulse * 0.15;
          float fog = 1.0 - smoothstep(20.0, 340.0, vDepth);
          float alpha = brightness * fog * 0.7;
          gl_FragColor = vec4(col * brightness * 1.5, alpha);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const nodeGeo = new THREE.SphereGeometry(0.35, 16, 12);

    for (let i = 0; i < rungCount; i++) {
      const t = (i + 0.5) / rungCount;
      const pA = strandACurve.getPoint(t);
      const pB = strandBCurve.getPoint(t);

      // Alternate rung thickness for major/minor groove pattern
      const isMajor = i % 3 === 0;
      const rungRadius = isMajor ? 0.1 : 0.06;

      const rungCurve = new THREE.LineCurve3(pA, pB);
      const rungGeo = new THREE.TubeGeometry(rungCurve, 4, rungRadius, 6, false);
      const rungMesh = new THREE.Mesh(rungGeo, rungMat);
      this.nerveMeshes.push(rungMesh);
      this.group.add(rungMesh);

      // Add nucleotide node spheres at both ends of major rungs
      if (isMajor) {
        const nodeA = new THREE.Mesh(nodeGeo, nodeGlowMat);
        nodeA.position.copy(pA);
        this.group.add(nodeA);

        const nodeB = new THREE.Mesh(nodeGeo, nodeGlowMat);
        nodeB.position.copy(pB);
        this.group.add(nodeB);
      }
    }

    // ---- Signal particles flowing along the helix ----
    const particleCount = 200;
    const pPositions = new Float32Array(particleCount * 3);
    const pColors = new Float32Array(particleCount * 3);
    this.particleSpeeds = new Float32Array(particleCount);
    this.particleCurves = [];

    const allCurves = [strandACurve, strandBCurve];

    for (let i = 0; i < particleCount; i++) {
      const curve = allCurves[i % 2];
      const t = Math.random();
      const pt = curve.getPoint(t);
      pPositions[i * 3] = pt.x;
      pPositions[i * 3 + 1] = pt.y;
      pPositions[i * 3 + 2] = pt.z;
      const c = new THREE.Color().setHSL(0.5 + Math.random() * 0.35, 1, 0.6);
      pColors[i * 3] = c.r; pColors[i * 3 + 1] = c.g; pColors[i * 3 + 2] = c.b;
      this.particleSpeeds[i] = 0.1 + Math.random() * 0.4;
      this.particleCurves.push({ curve, t });
    }

    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(pPositions, 3));
    pGeo.setAttribute('color', new THREE.BufferAttribute(pColors, 3));

    // Create round particle texture
    const pCanvas = document.createElement('canvas');
    pCanvas.width = 64; pCanvas.height = 64;
    const pCtx = pCanvas.getContext('2d');
    const gradient = pCtx.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.3, 'rgba(255,255,255,0.5)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    pCtx.fillStyle = gradient;
    pCtx.fillRect(0, 0, 64, 64);
    const particleTex = new THREE.CanvasTexture(pCanvas);

    this.flowParticles = new THREE.Points(pGeo, new THREE.PointsMaterial({
      size: 1.2, map: particleTex, vertexColors: true, transparent: true, opacity: 0.9,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.group.add(this.flowParticles);
  }

  update(time) {
    if (this.modelLoaded && this.spineModel) {
      this.spineModel.rotation.y = time * 0.1;
      return;
    }

    // Update shader uniforms — purely visual pulse (NO audio reactivity)
    if (this.pulseUniforms) {
      this.pulseUniforms.uTime.value = time;
    }

    // Gentle visual rotation
    this.group.rotation.y = time * 0.05;

    // Animate signal particles along their curves
    if (this.flowParticles && this.particleCurves) {
      const positions = this.flowParticles.geometry.attributes.position.array;
      for (let i = 0; i < this.particleCurves.length; i++) {
        const p = this.particleCurves[i];
        p.t += this.particleSpeeds[i] * 0.0008;
        if (p.t > 1) p.t -= 1;
        const pt = p.curve.getPoint(p.t);
        positions[i * 3] = pt.x;
        positions[i * 3 + 1] = pt.y;
        positions[i * 3 + 2] = pt.z;
      }
      this.flowParticles.geometry.attributes.position.needsUpdate = true;
    }
  }
}

// ---- SPINE FLOW PARTICLES (instanced, simplex noise, scroll-reactive) ----

// Simplex-style noise (fast 3D)
const _snGrad3 = [[1,1,0],[-1,1,0],[1,-1,0],[-1,-1,0],[1,0,1],[-1,0,1],[1,0,-1],[-1,0,-1],[0,1,1],[0,-1,1],[0,1,-1],[0,-1,-1]];
const _snPerm = new Uint8Array(512);
{ const p = []; for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) _snPerm[i] = p[i & 255]; }

function simplex3(x, y, z) {
  const F3 = 1/3, G3 = 1/6;
  const s = (x+y+z)*F3;
  const i = Math.floor(x+s), j = Math.floor(y+s), k = Math.floor(z+s);
  const t = (i+j+k)*G3;
  const X0 = i-t, Y0 = j-t, Z0 = k-t;
  const x0 = x-X0, y0 = y-Y0, z0 = z-Z0;
  let i1,j1,k1,i2,j2,k2;
  if (x0>=y0) { if (y0>=z0) {i1=1;j1=0;k1=0;i2=1;j2=1;k2=0;} else if (x0>=z0) {i1=1;j1=0;k1=0;i2=1;j2=0;k2=1;} else {i1=0;j1=0;k1=1;i2=1;j2=0;k2=1;} }
  else { if (y0<z0) {i1=0;j1=0;k1=1;i2=0;j2=1;k2=1;} else if (x0<z0) {i1=0;j1=1;k1=0;i2=0;j2=1;k2=1;} else {i1=0;j1=1;k1=0;i2=1;j2=1;k2=0;} }
  const x1=x0-i1+G3,y1=y0-j1+G3,z1=z0-k1+G3;
  const x2=x0-i2+2*G3,y2=y0-j2+2*G3,z2=z0-k2+2*G3;
  const x3=x0-1+3*G3,y3=y0-1+3*G3,z3=z0-1+3*G3;
  const ii=i&255,jj=j&255,kk=k&255;
  function dot3(gi,x,y,z){const g=_snGrad3[gi%12];return g[0]*x+g[1]*y+g[2]*z;}
  let n0=0,n1=0,n2=0,n3=0;
  let t0=0.6-x0*x0-y0*y0-z0*z0; if(t0>0){t0*=t0;n0=t0*t0*dot3(_snPerm[ii+_snPerm[jj+_snPerm[kk]]],x0,y0,z0);}
  let t1=0.6-x1*x1-y1*y1-z1*z1; if(t1>0){t1*=t1;n1=t1*t1*dot3(_snPerm[ii+i1+_snPerm[jj+j1+_snPerm[kk+k1]]],x1,y1,z1);}
  let t2=0.6-x2*x2-y2*y2-z2*z2; if(t2>0){t2*=t2;n2=t2*t2*dot3(_snPerm[ii+i2+_snPerm[jj+j2+_snPerm[kk+k2]]],x2,y2,z2);}
  let t3=0.6-x3*x3-y3*y3-z3*z3; if(t3>0){t3*=t3;n3=t3*t3*dot3(_snPerm[ii+1+_snPerm[jj+1+_snPerm[kk+1]]],x3,y3,z3);}
  return 32*(n0+n1+n2+n3);
}

class SpineFlowParticles {
  constructor(spineCurve, count, strandBCurve) {
    this.spineCurve = spineCurve;
    this.strandBCurve = strandBCurve || spineCurve;
    this.count = count || 400;
    this.scrollSpeed = 0;
    this.prevScroll = 0;
    this.audioPulse = 0;

    // Base particle geometry (larger quad so circle fits fully)
    const baseGeo = new THREE.PlaneGeometry(1.0, 1.0);

    // Instanced mesh
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uScrollSpeed: { value: 0 },
        uAudioPulse: { value: 0 },
      },
      vertexShader: `
        attribute float aT;
        attribute float aSpeed;
        attribute float aSeed;
        uniform float uTime;
        uniform float uAudioPulse;
        varying float vAlpha;
        varying vec3 vColor;
        varying vec2 vUv;

        void main() {
          vUv = uv;

          // Richer color palette: cycle through purple → cyan → teal → pink
          float colorT = fract(aT + aSeed * 0.001);
          vec3 purple = vec3(0.42, 0.39, 1.0);
          vec3 cyan = vec3(0.0, 0.85, 0.9);
          vec3 teal = vec3(0.0, 0.83, 0.67);
          vec3 pink = vec3(1.0, 0.42, 0.62);

          vec3 c1 = mix(purple, cyan, smoothstep(0.0, 0.33, colorT));
          vec3 c2 = mix(c1, teal, smoothstep(0.33, 0.66, colorT));
          vColor = mix(c2, pink, smoothstep(0.66, 1.0, colorT));
          // Brighten on pulse
          float pulse = sin(uTime * 2.0 + aSeed) * 0.5 + 0.5;
          vColor += vec3(0.12) * pulse + vec3(0.28, 0.42, 0.6) * uAudioPulse;

          // Fade in at the fox-base origin, disappear near the bottom.
          float edgeFade = smoothstep(0.0, 0.04, aT) * smoothstep(1.0, 0.82, aT);
          float lowerTaper = mix(1.0, 0.38, smoothstep(0.55, 1.0, aT));
          vAlpha = edgeFade * lowerTaper * (0.18 + (1.0 - aT) * 0.16 + uAudioPulse * 0.16);

          // Billboard: use instance matrix for position, face camera
          vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          // Breathing scale plus a soft bass pulse.
          float breathe = 1.0 + sin(uTime * 1.5 + aSeed * 3.0) * 0.18;
          float beat = 1.0 + uAudioPulse * (0.32 + pulse * 0.14);
          float scale = (0.55 + (1.0 - aT) * 0.42) * 0.5 * lowerTaper * breathe * beat;
          mvPosition.xy += position.xy * scale;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        varying float vAlpha;
        varying vec3 vColor;
        varying vec2 vUv;

        void main() {
          // Radial distance from center of quad (UV 0..1 → centered -0.5..0.5)
          vec2 center = vUv - 0.5;
          float dist = length(center) * 2.0; // 0 at center, 1 at edge

          // Discard outside circle
          if (dist > 1.0) discard;

          // Multi-layer glow — bright core with wide soft halo
          float core = exp(-dist * dist * 10.0);  // tight bright center
          float mid  = exp(-dist * dist * 4.0);   // mid glow
          float halo = exp(-dist * dist * 1.5);   // wide soft outer
          float soft = core * 0.5 + mid * 0.3 + halo * 0.2;

          gl_FragColor = vec4(vColor * (1.0 + core * 1.0), vAlpha * soft);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.mesh = new THREE.InstancedMesh(baseGeo, mat, this.count);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    // Per-instance attributes
    const aT = new Float32Array(this.count);
    const aSpeed = new Float32Array(this.count);
    const aSeed = new Float32Array(this.count);

    // Initialize across the full path; each particle respawns at the fox-base origin.
    this.particles = [];
    for (let i = 0; i < this.count; i++) {
      const t = Math.random();
      const speed = 0.025 + Math.random() * 0.075;
      const seed = Math.random() * 1000;
      const strand = i < this.count / 2 ? 0 : 1; // half on each strand
      aT[i] = t;
      aSpeed[i] = speed;
      aSeed[i] = seed;
      this.particles.push({ t, speed, seed, strand, driftX: 0, driftZ: 0 });
    }

    // Add instanced attributes
    baseGeo.setAttribute('aT', new THREE.InstancedBufferAttribute(aT, 1));
    baseGeo.setAttribute('aSpeed', new THREE.InstancedBufferAttribute(aSpeed, 1));
    baseGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(aSeed, 1));

    this.aTAttr = baseGeo.getAttribute('aT');
    this.dummy = new THREE.Object3D();

    // Position just behind the fox so the entry swirl remains visible around the silhouette.
    this.mesh.position.copy(SPINE_ORIGIN);
    // Will be added to fox group in init, not scene root
  }

  update(time, scrollProgress, audioBass) {
    // Calculate scroll velocity
    const scrollDelta = Math.abs(scrollProgress - this.prevScroll);
    this.prevScroll = scrollProgress;
    // Smooth scroll speed
    this.scrollSpeed += (scrollDelta * 60 - this.scrollSpeed) * 0.1;
    const beatTarget = Math.min(0.55, (audioBass || 0) * 0.65);
    this.audioPulse += (beatTarget - this.audioPulse) * (beatTarget > this.audioPulse ? 0.22 : 0.08);
    const scrollBoost = 1 + this.scrollSpeed * 12;

    this.mesh.material.uniforms.uTime.value = time;
    this.mesh.material.uniforms.uScrollSpeed.value = this.scrollSpeed;
    this.mesh.material.uniforms.uAudioPulse.value = this.audioPulse;

    for (let i = 0; i < this.count; i++) {
      const p = this.particles[i];

      // Move downward along spine (t: 0=fox-base origin → 1=bottom/disappear)
      p.t += p.speed * 0.00075 * scrollBoost;
      if (p.t > 1) {
        p.t = 0;
        p.seed = Math.random() * 1000;
      }

      // Get position on the assigned helix strand
      const curve = p.strand === 0 ? this.spineCurve : this.strandBCurve;
      const pt = curve.getPoint(p.t);

      // Tight noise turbulence — particles hug the helix
      const noiseScale = 0.08;
      const nx = simplex3(pt.x * noiseScale + p.seed, time * 0.03, pt.y * noiseScale) * 1.2;
      const nz = simplex3(pt.z * noiseScale, time * 0.025 + p.seed, pt.y * noiseScale) * 1.2;
      const ny = simplex3(pt.x * noiseScale, pt.z * noiseScale, time * 0.02 + p.seed) * 0.5;

      // Slight drift that increases with scroll
      const driftMul = 1 + this.scrollSpeed * 2;

      let x = pt.x + nx * driftMul;
      let y = pt.y + ny;
      let z = pt.z + nz * driftMul;

      // At the fox base, begin as a larger visible swirl around the head/neck,
      // then tighten into the spine so the trail feels born from the model.
      const entryZone = 0.2;
      if (p.t < entryZone) {
        const entry = 1 - (p.t / entryZone);
        const orbitAngle = p.seed + p.t * Math.PI * 2 * 5.5 + time * 0.45;
        const orbitRadius = 3 + entry * 10;
        const orbitX = Math.cos(orbitAngle) * orbitRadius;
        const orbitZ = Math.sin(orbitAngle) * orbitRadius;
        x = x * (1 - entry) + orbitX * entry;
        z = z * (1 - entry) + orbitZ * entry;
        y += Math.sin(orbitAngle * 0.8) * entry * 3.0;
      }

      this.dummy.position.set(x, y, z);

      // Face camera (billboard handled in shader, just set identity rotation)
      this.dummy.rotation.set(0, 0, 0);

      // Scale: smaller near bottom, larger near top, boost with scroll (50% smaller)
      const lowerScaleTaper = 1 - Math.max(0, (p.t - 0.55) / 0.45) * 0.45;
      const scale = (0.25 + (1 - p.t) * 0.5) * lowerScaleTaper * (1 + this.scrollSpeed * 2 + this.audioPulse * 0.35);
      this.dummy.scale.setScalar(scale);

      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);

      // Update aT for color/alpha in shader
      this.aTAttr.array[i] = p.t; // 0 at top, 1 at bottom
    }

    this.mesh.instanceMatrix.needsUpdate = true;
    this.aTAttr.needsUpdate = true;
  }
}

// ---- HELIX DUST CLOUD ----
class HelixDustCloud {
  constructor(spineCurve, strandBCurve) {
    this.spineCurve = spineCurve;
    this.strandBCurve = strandBCurve;
    this.count = 900;
    this.particles = [];

    // Procedural soft dust texture with richer gradient
    const canvas = document.createElement('canvas');
    canvas.width = 128; canvas.height = 128;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(140, 130, 255, 0.7)');
    grad.addColorStop(0.15, 'rgba(100, 160, 255, 0.4)');
    grad.addColorStop(0.35, 'rgba(60, 120, 220, 0.15)');
    grad.addColorStop(0.6, 'rgba(40, 80, 180, 0.05)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    const dustTex = new THREE.CanvasTexture(canvas);

    const positions = new Float32Array(this.count * 3);
    const scales = new Float32Array(this.count);
    const alphas = new Float32Array(this.count);
    const colors = new Float32Array(this.count * 3);

    for (let i = 0; i < this.count; i++) {
      const t = i < this.count * 0.35 ? Math.random() * 0.18 : Math.random();
      const curve = Math.random() < 0.5 ? spineCurve : strandBCurve;
      const pt = curve.getPoint(t);
      // Multi-layer spread: inner wisps tight, outer wisps wide
      const layer = Math.random();
      const spreadR = layer < 0.4 ? (1.5 + Math.random() * 4) :
                      layer < 0.75 ? (4 + Math.random() * 8) :
                      (8 + Math.random() * 14);
      const spreadAngle = Math.random() * Math.PI * 2;
      positions[i * 3] = pt.x + Math.cos(spreadAngle) * spreadR;
      positions[i * 3 + 1] = pt.y + (Math.random() - 0.5) * 5;
      positions[i * 3 + 2] = pt.z + Math.sin(spreadAngle) * spreadR;

      // Varied sizes — inner particles smaller, outer larger and more diffuse
      scales[i] = layer < 0.4 ? (1 + Math.random() * 2.5) :
                  layer < 0.75 ? (2 + Math.random() * 4) :
                  (3 + Math.random() * 6);

      alphas[i] = layer < 0.4 ? (0.06 + Math.random() * 0.14) :
                  layer < 0.75 ? (0.03 + Math.random() * 0.08) :
                  (0.015 + Math.random() * 0.04);

      // Varied colors: purple, cyan, teal, soft pink
      const hue = Math.random();
      let r, g, b;
      if (hue < 0.3) { r = 0.45; g = 0.4; b = 1.0; }      // purple
      else if (hue < 0.55) { r = 0.2; g = 0.75; b = 0.9; }  // cyan
      else if (hue < 0.8) { r = 0.15; g = 0.7; b = 0.6; }   // teal
      else { r = 0.8; g = 0.4; b = 0.6; }                    // pink
      colors[i * 3] = r;
      colors[i * 3 + 1] = g;
      colors[i * 3 + 2] = b;

      this.particles.push({
        t,
        spreadR,
        spreadAngle,
        driftSpeed: (Math.random() - 0.5) * 0.15,
        floatSpeed: 0.08 + Math.random() * 0.25,
        floatAmp: 0.4 + Math.random() * 2.5,
        orbitSpeed: (Math.random() - 0.5) * 0.06,
        baseAlpha: alphas[i],
        strand: Math.random() < 0.5 ? 0 : 1,
        layer,
      });
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aScale', new THREE.BufferAttribute(scales, 1));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));
    geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: dustTex },
        uTime: { value: 0 },
      },
      vertexShader: /* glsl */`
        attribute float aScale;
        attribute float aAlpha;
        attribute vec3 aColor;
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          vAlpha = aAlpha;
          vColor = aColor;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aScale * (300.0 / -mvPos.z);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */`
        uniform sampler2D uMap;
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          vec4 tex = texture2D(uMap, gl_PointCoord);
          float dist = length(gl_PointCoord - 0.5) * 2.0;
          if (dist > 1.0) discard;
          float soft = exp(-dist * dist * 1.2);
          gl_FragColor = vec4(vColor * tex.rgb * 1.5, vAlpha * soft * tex.a);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.points = new THREE.Points(geo, mat);
    this.points.position.copy(SPINE_ORIGIN);
    // Will be added to fox group in init, not scene root
  }

  update(time) {
    const pos = this.points.geometry.attributes.position.array;
    const alphaArr = this.points.geometry.attributes.aAlpha.array;

    for (let i = 0; i < this.count; i++) {
      const d = this.particles[i];
      const curve = d.strand === 0 ? this.spineCurve : this.strandBCurve;

      // Slowly drift along the full helix.
      d.t += d.driftSpeed * 0.0005;
      if (d.t > 1) d.t -= 1;
      if (d.t < 0) d.t += 1;

      // Slowly orbit around helix axis
      d.spreadAngle += d.orbitSpeed * 0.01;

      const pt = curve.getPoint(d.t);
      pos[i * 3] = pt.x + Math.cos(d.spreadAngle) * d.spreadR;
      pos[i * 3 + 1] = pt.y + Math.sin(time * d.floatSpeed) * d.floatAmp;
      pos[i * 3 + 2] = pt.z + Math.sin(d.spreadAngle) * d.spreadR;

      // Gentle alpha pulsing
      alphaArr[i] = d.baseAlpha * (0.7 + Math.sin(time * 0.3 + i * 0.5) * 0.3);
    }

    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.aAlpha.needsUpdate = true;
    this.points.material.uniforms.uTime.value = time;
  }
}

// ---- 3D JELLYFISH (Active Theory geometry + iridescent displacement shader) ----
class JellyfishSwarm {
  constructor(count) {
    this.group = new THREE.Group();
    this.jellies = [];
    this.count = count || (isMobile ? 4 : 8);
    this.loaded = false;

    // Check initial state from localStorage (same key app.js uses)
    const stored = localStorage.getItem('snfx-jelly');
    this.group.visible = stored === null ? true : stored === 'true';

    // Listen for toggle events from app.js
    window.addEventListener('snfx-jellyfish-toggle', (e) => {
      this.group.visible = !!e.detail;
    });

    this.load();
  }

  async load() {
    try {
      const res = await fetch('/models-alternative/home/jellyfish.json');
      const data = await res.json();

      const baseGeo = new THREE.BufferGeometry();
      baseGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(data.position), 3));
      if (data.normal) {
        baseGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(data.normal), 3));
      } else {
        baseGeo.computeVertexNormals();
      }

      for (let i = 0; i < this.count; i++) {
        const jelly = this.createJelly(baseGeo, i);
        this.jellies.push(jelly);
        this.group.add(jelly.mesh);
      }

      scene.add(this.group);
      this.loaded = true;
    } catch (e) {
      console.warn('[scene] Failed to load jellyfish model:', e.message);
    }
  }

  createJelly(geo, index) {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPhase: { value: Math.random() * Math.PI * 2 },
        uHue: { value: 0.75 + Math.random() * 0.5 },
        uOpacity: { value: 0.25 + Math.random() * 0.15 },
      },
      vertexShader: /* glsl */`
        uniform float uTime;
        uniform float uPhase;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        varying float vDisplacement;
        varying float vY;

        void main() {
          vNormal = normalize(normalMatrix * normal);
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vViewDir = normalize(-mvPos.xyz);
          vY = position.y;

          // Contract/push swimming cycle
          float cycle = sin(uTime * 1.0 + uPhase);
          float contractPhase = smoothstep(-1.0, 1.0, cycle); // 0=contracted, 1=expanded
          float bellMask = smoothstep(-0.1, 0.8, position.y); // bell is upper part

          // Bell contracts inward and elongates on push, expands and flattens on relax
          float radialPulse = mix(-0.35, 0.15, contractPhase) * bellMask;
          float verticalPulse = mix(0.15, -0.06, contractPhase) * bellMask;

          // Tentacles trail BEHIND the bell motion — react to bell with delay
          // When bell contracts (contractPhase→0), tentacles spread outward/upward
          // When bell expands (contractPhase→1), tentacles trail downward/inward
          float tentacleMask = 1.0 - smoothstep(-0.5, 0.1, position.y);
          float delayedCycle = sin(uTime * 1.0 + uPhase - 1.2 + position.y * 2.0); // phase-delayed, cascading down
          float tentacleSpread = delayedCycle * 0.2 * tentacleMask;
          float tentacleDrift = cos(uTime * 1.0 + uPhase - 1.5 + position.y * 1.5) * 0.12 * tentacleMask;

          vec3 newPos = position;
          newPos.xz *= 1.0 + radialPulse;
          newPos.y *= 1.0 + verticalPulse;
          newPos.x += tentacleSpread;
          newPos.z += tentacleDrift;

          vDisplacement = contractPhase;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(newPos, 1.0);
        }
      `,
      fragmentShader: /* glsl */`
        uniform float uTime;
        uniform float uPhase;
        uniform float uHue;
        uniform float uOpacity;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        varying float vDisplacement;
        varying float vY;

        vec3 hsl2rgb(float h, float s, float l) {
          vec3 rgb = clamp(abs(mod(h*6.0+vec3(0.0,4.0,2.0),6.0)-3.0)-1.0, 0.0, 1.0);
          return l + s * (rgb - 0.5) * (1.0 - abs(2.0*l - 1.0));
        }

        void main() {
          float fresnel = 1.0 - max(dot(vNormal, vViewDir), 0.0);
          fresnel = pow(fresnel, 4.0);

          // Iridescent color — soap bubble rainbow
          float hueShift = uHue + fresnel * 0.25 + sin(uTime * 0.15 + uPhase) * 0.1 + vY * 0.1;
          vec3 baseColor = hsl2rgb(hueShift, 0.4, 0.4);
          vec3 rimColor = hsl2rgb(hueShift + 0.2, 0.5, 0.5);

          vec3 color = mix(baseColor, rimColor, fresnel * 0.6);

          // Subtle inner glow on bell during push — rainbow tinted
          float innerGlow = smoothstep(0.3, 0.8, vY) * vDisplacement * 0.1;
          color += hsl2rgb(hueShift + 0.3, 0.4, 0.4) * innerGlow;

          float alpha = (0.12 + fresnel * 0.15 + innerGlow * 0.2) * uOpacity;
          gl_FragColor = vec4(color, alpha);
        }
      `,
      transparent: true,
      blending: THREE.NormalBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.Mesh(geo, mat);

    // Position: evenly staggered vertically so they don't clump
    const side = index % 2 === 0 ? -1 : 1;
    const xSpread = 8 + Math.random() * 12; // min 8 units from center to avoid fox
    const totalRange = 110; // from -55 to +55
    const ySpread = -55 + (index / this.count) * totalRange + (Math.random() - 0.5) * 10;
    const zSpread = -10 + Math.random() * 40;

    mesh.position.set(side * xSpread, ySpread, zSpread);
    mesh.scale.setScalar(3.0 + Math.random() * 4.0);
    mesh.rotation.set(
      (Math.random() - 0.5) * 0.3,
      Math.random() * Math.PI * 2,
      (Math.random() - 0.5) * 0.2
    );

    return {
      mesh,
      phase: mat.uniforms.uPhase.value,
      vy: 0,
      baseY: mesh.position.y,
      driftX: (Math.random() - 0.5) * 0.3,
      wobbleSpeed: 0.15 + Math.random() * 0.2,
      pulseSpeed: 0.5 + Math.random() * 0.3,
    };
  }

  update(time, audioBass) {
    if (!this.loaded || !this.group.visible) return;
    const bassBoost = audioBass || 0;

    for (const j of this.jellies) {
      j.mesh.material.uniforms.uTime.value = time;

      // Contract = accelerate (2x), expand = decelerate
      // Bass makes contractions faster and stronger
      const pulseRate = 1.0 + bassBoost * 2.0;
      const cycle = Math.sin(time * pulseRate + j.phase);
      const contracting = Math.max(0, -cycle); // 0→1 during contraction
      const expanding = Math.max(0, cycle);     // 0→1 during expansion

      // Accelerate on contraction, decelerate on expansion
      const contractForce = 0.003 + bassBoost * 0.008;
      j.vy += contracting * contractForce;  // push up when contracting
      j.vy *= 1.0 - expanding * 0.04; // slow down when expanding
      j.vy = Math.min(Math.max(j.vy, 0.0002), 0.025 + bassBoost * 0.02); // always moving up slightly, capped
      j.mesh.position.y += j.vy;

      // Very gentle drift
      j.mesh.position.x += Math.sin(time * j.wobbleSpeed * 0.2 + j.phase) * 0.001;
      j.mesh.position.z += Math.cos(time * j.wobbleSpeed * 0.15 + j.phase) * 0.0008;

      // Avoid fox head (centered at ~0, 10, 0 with radius ~12)
      const dx = j.mesh.position.x;
      const dy = j.mesh.position.y - 10;
      const dz = j.mesh.position.z;
      const distToFox = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const avoidRadius = 14;
      if (distToFox < avoidRadius) {
        const pushStrength = (avoidRadius - distToFox) / avoidRadius * 0.05;
        j.mesh.position.x += (dx / distToFox) * pushStrength;
        j.mesh.position.z += (dz / distToFox) * pushStrength;
      }

      // Barely perceptible rotation
      j.mesh.rotation.y += 0.0002;
      j.mesh.rotation.z = Math.sin(time * 0.15 + j.phase) * 0.02;

      // Continuous loop: wrap seamlessly when past top
      if (j.mesh.position.y > 55) {
        j.mesh.position.y = -55;
        j.vy = 0.001;
      }
    }
  }
}

// ---- AMBIENT GLOW PARTICLES ----
class OxygenBubbles {
  constructor() {
    this.group = new THREE.Group();
    this.count = 80;
    this.particles = [];

    // Create a soft glow texture procedurally
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, 'rgba(140, 180, 255, 1)');
    gradient.addColorStop(0.3, 'rgba(108, 99, 255, 0.5)');
    gradient.addColorStop(0.7, 'rgba(0, 212, 170, 0.15)');
    gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 64, 64);
    const glowTex = new THREE.CanvasTexture(canvas);

    const positions = new Float32Array(this.count * 3);
    const scales = new Float32Array(this.count);

    for (let i = 0; i < this.count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const radius = 10 + Math.random() * 20;
      const height = -Math.random() * 120;
      positions[i * 3] = Math.cos(angle) * radius;
      positions[i * 3 + 1] = height;
      positions[i * 3 + 2] = Math.sin(angle) * radius;
      scales[i] = Math.random() * 2 + 0.5;

      this.particles.push({
        angle,
        radius,
        baseY: height,
        speed: Math.random() * 0.4 + 0.2,
        orbitSpeed: (Math.random() - 0.5) * 0.6,
        floatAmp: Math.random() * 4 + 1.5,
        baseScale: scales[i],
      });
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aScale', new THREE.BufferAttribute(scales, 1));

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: glowTex },
        uTime: { value: 0 },
      },
      vertexShader: /* glsl */`
        attribute float aScale;
        varying float vScale;
        void main() {
          vScale = aScale;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aScale * (250.0 / -mvPos.z);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */`
        uniform sampler2D uMap;
        varying float vScale;
        void main() {
          vec4 tex = texture2D(uMap, gl_PointCoord);
          float alpha = tex.a * 0.45;
          vec3 color = tex.rgb;
          gl_FragColor = vec4(color, alpha);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.points = new THREE.Points(geo, mat);
    this.group.add(this.points);
    this.group.position.set(0, 10, 0);
    scene.add(this.group);
  }

  update(time, audioMid) {
    const midBoost = audioMid || 0;
    const pos = this.points.geometry.attributes.position.array;
    for (let i = 0; i < this.count; i++) {
      const d = this.particles[i];
      d.angle += d.orbitSpeed * (0.004 + midBoost * 0.008);
      pos[i * 3] = Math.cos(d.angle) * d.radius;
      pos[i * 3 + 2] = Math.sin(d.angle) * d.radius;
      pos[i * 3 + 1] = d.baseY + Math.sin(time * d.speed * (1 + midBoost)) * d.floatAmp;
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.material.uniforms.uTime.value = time;
    this.group.rotation.y = time * (0.015 + midBoost * 0.02);
  }
}

// ---- GPU REACTIVE PARTICLES ----
// Second particle layer driven by GPUComputationRenderer.
// Reacts to: mouse proximity (repulsion), neural pulses (shockwave), scroll velocity (wind).
class GPUReactiveParticles {
  constructor() {
    this.SIZE = 64; // 64×64 = 4096 particles
    this.count = this.SIZE * this.SIZE;
    this.pulseTime = -999; // last neural pulse timestamp
    this.pulseOrigin = new THREE.Vector3(0, -10, 0);
    this.scrollSpeed = 0;
    this.prevScroll = 0;

    // --- GPU Computation ---
    this.gpuCompute = new GPUComputationRenderer(this.SIZE, this.SIZE, renderer);

    // Position texture: xyz = position, w = life
    const dtPos = this.gpuCompute.createTexture();
    // Velocity texture: xyz = velocity, w = mass
    const dtVel = this.gpuCompute.createTexture();

    // Fill initial data
    this.fillPositionTexture(dtPos);
    this.fillVelocityTexture(dtVel);

    // Position compute shader
    this.posVar = this.gpuCompute.addVariable('texturePosition', /* glsl */`
      uniform float uTime;
      uniform float uDelta;
      uniform float uMorphStrength;
      void main() {
        vec2 uv = gl_FragCoord.xy / resolution.xy;
        vec4 pos = texture2D(texturePosition, uv);
        vec4 vel = texture2D(textureVelocity, uv);

        // Integrate velocity
        pos.xyz += vel.xyz * uDelta;

        // Shape morph attraction: pull toward helix when audio is strong
        if (uMorphStrength > 0.01) {
          float particleId = uv.x * 64.0 + uv.y * 64.0 * 64.0;
          float helixT = fract(particleId / 4096.0);
          float helixAngle = helixT * 6.2831 * 8.0 + uTime * 0.7;
          float helixR = mix(18.0, 7.0, helixT) + sin(helixT * 6.2831 * 3.0) * 3.5;
          vec3 target = vec3(
            cos(helixAngle) * helixR,
            -15.0 - helixT * 320.0,
            sin(helixAngle) * helixR
          );
          pos.xyz = mix(pos.xyz, target, uMorphStrength * uDelta * 3.5);
        }

        // Life decay
        pos.w -= uDelta * (0.08 + length(vel.xyz) * 0.01);

        // Respawn when dead
        if (pos.w <= 0.0) {
          // Spawn from the fox-base origin, then flow downward along the helix.
          float angle = fract(sin(dot(uv, vec2(12.9898, 78.233)) + uTime) * 43758.5453) * 6.2831;
          float r = 9.0 + fract(sin(dot(uv, vec2(45.164, 92.137)) + uTime * 0.7) * 12345.6) * 11.0;
          float drop = fract(sin(dot(uv.yx, vec2(93.989, 67.345)) + uTime) * 23421.631) * 24.0;
          pos.x = cos(angle) * r;
          pos.y = -15.0 - drop;
          pos.z = sin(angle) * r;
          pos.w = 3.5 + fract(sin(dot(uv, vec2(71.137, 38.912)) + uTime) * 65432.1) * 5.5; // 3.5-9s life
        }

        gl_FragColor = pos;
      }
    `, dtPos);

    // Velocity compute shader
    this.velVar = this.gpuCompute.addVariable('textureVelocity', /* glsl */`
      uniform float uTime;
      uniform float uDelta;
      uniform vec3 uMouse3D;
      uniform float uPulseTime;
      uniform vec3 uPulseOrigin;
      uniform float uScrollWind;
      uniform float uAudioBass;
      uniform float uAudioMid;
      uniform float uAudioHigh;

      // Simplex noise for organic motion
      vec3 mod289(vec3 x) { return x - floor(x * (1.0/289.0)) * 289.0; }
      vec4 mod289(vec4 x) { return x - floor(x * (1.0/289.0)) * 289.0; }
      vec4 permute(vec4 x) { return mod289(((x*34.0)+1.0)*x); }
      vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

      float snoise(vec3 v) {
        const vec2 C = vec2(1.0/6.0, 1.0/3.0);
        const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
        vec3 i = floor(v + dot(v, C.yyy));
        vec3 x0 = v - i + dot(i, C.xxx);
        vec3 g = step(x0.yzx, x0.xyz);
        vec3 l = 1.0 - g;
        vec3 i1 = min(g.xyz, l.zxy);
        vec3 i2 = max(g.xyz, l.zxy);
        vec3 x1 = x0 - i1 + C.xxx;
        vec3 x2 = x0 - i2 + C.yyy;
        vec3 x3 = x0 - D.yyy;
        i = mod289(i);
        vec4 p = permute(permute(permute(
          i.z + vec4(0.0, i1.z, i2.z, 1.0))
          + i.y + vec4(0.0, i1.y, i2.y, 1.0))
          + i.x + vec4(0.0, i1.x, i2.x, 1.0));
        float n_ = 0.142857142857;
        vec3 ns = n_ * D.wyz - D.xzx;
        vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
        vec4 x_ = floor(j * ns.z);
        vec4 y_ = floor(j - 7.0 * x_);
        vec4 x = x_ * ns.x + ns.yyyy;
        vec4 y = y_ * ns.x + ns.yyyy;
        vec4 h = 1.0 - abs(x) - abs(y);
        vec4 b0 = vec4(x.xy, y.xy);
        vec4 b1 = vec4(x.zw, y.zw);
        vec4 s0 = floor(b0)*2.0 + 1.0;
        vec4 s1 = floor(b1)*2.0 + 1.0;
        vec4 sh = -step(h, vec4(0.0));
        vec4 a0 = b0.xzyw + s0.xzyw*sh.xxyy;
        vec4 a1 = b1.xzyw + s1.xzyw*sh.zzww;
        vec3 p0 = vec3(a0.xy, h.x);
        vec3 p1 = vec3(a0.zw, h.y);
        vec3 p2 = vec3(a1.xy, h.z);
        vec3 p3 = vec3(a1.zw, h.w);
        vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));
        p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
        vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
        m = m * m;
        return 42.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
      }

      void main() {
        vec2 uv = gl_FragCoord.xy / resolution.xy;
        vec4 pos = texture2D(texturePosition, uv);
        vec4 vel = texture2D(textureVelocity, uv);

        vec3 acceleration = vec3(0.0);

        // 1) MOUSE REPULSION
        vec3 toMouse = pos.xyz - uMouse3D;
        float mouseDist = length(toMouse);
        if (mouseDist < 25.0 && mouseDist > 0.01) {
          float repulse = (1.0 - mouseDist / 25.0);
          repulse = repulse * repulse * repulse; // cubic falloff
          acceleration += normalize(toMouse) * repulse * 30.0;
        }

        // 2) NEURAL PULSE SHOCKWAVE
        float timeSincePulse = uTime - uPulseTime;
        if (timeSincePulse < 3.0 && timeSincePulse > 0.0) {
          float waveRadius = timeSincePulse * 25.0; // expand at 25 units/s
          float waveWidth = 8.0;
          vec3 toPulse = pos.xyz - uPulseOrigin;
          float distFromOrigin = length(toPulse);
          float waveDelta = abs(distFromOrigin - waveRadius);
          if (waveDelta < waveWidth) {
            float waveStrength = (1.0 - waveDelta / waveWidth) * exp(-timeSincePulse * 0.8);
            acceleration += normalize(toPulse) * waveStrength * 25.0;
          }
        }

        // 3) SCROLL WIND — lateral + upward force
        acceleration.x += uScrollWind * 10.0 * snoise(pos.xyz * 0.05 + uTime * 0.2);
        acceleration.y += abs(uScrollWind) * 6.0;
        acceleration.z += uScrollWind * 6.0 * snoise(pos.zyx * 0.05 + uTime * 0.3);

        // 4) ORGANIC CURL NOISE drift
        float ns = 0.04;
        acceleration.x += snoise(vec3(pos.xyz * ns + uTime * 0.08)) * 2.5;
        acceleration.y += snoise(vec3(pos.yxz * ns + uTime * 0.06)) * 1.5;
        acceleration.z += snoise(vec3(pos.zxy * ns + uTime * 0.09)) * 2.5;

        // 5) GENTLE ATTRACTION toward center (prevents escape)
        vec3 toCenter = vec3(0.0, -165.0, 0.0) - pos.xyz;
        float centerDist = length(toCenter);
        if (centerDist > 30.0) {
          acceleration += normalize(toCenter) * (centerDist - 30.0) * 0.3;
        }

        // 6) Audio intentionally does not apply force here; render size handles bass pulse.

        // Integrate
        vel.xyz += acceleration * uDelta;

        // Damping (higher = more calm)
        vel.xyz *= 0.92;

        // Speed limit
        float speed = length(vel.xyz);
        if (speed > 35.0) vel.xyz = vel.xyz / speed * 35.0;

        gl_FragColor = vel;
      }
    `, dtVel);

    // Set dependencies
    this.gpuCompute.setVariableDependencies(this.posVar, [this.posVar, this.velVar]);
    this.gpuCompute.setVariableDependencies(this.velVar, [this.posVar, this.velVar]);

    // Uniforms
    this.posVar.material.uniforms.uTime = { value: 0 };
    this.posVar.material.uniforms.uDelta = { value: 0 };
    this.posVar.material.uniforms.uMorphStrength = { value: 0 };

    this.velVar.material.uniforms.uTime = { value: 0 };
    this.velVar.material.uniforms.uDelta = { value: 0 };
    this.velVar.material.uniforms.uMouse3D = { value: new THREE.Vector3() };
    this.velVar.material.uniforms.uPulseTime = { value: -999 };
    this.velVar.material.uniforms.uPulseOrigin = { value: new THREE.Vector3(0, -10, 0) };
    this.velVar.material.uniforms.uScrollWind = { value: 0 };
    this.velVar.material.uniforms.uAudioBass = { value: 0 };
    this.velVar.material.uniforms.uAudioMid = { value: 0 };
    this.velVar.material.uniforms.uAudioHigh = { value: 0 };

    // Wrapping
    this.posVar.wrapS = THREE.RepeatWrapping;
    this.posVar.wrapT = THREE.RepeatWrapping;
    this.velVar.wrapS = THREE.RepeatWrapping;
    this.velVar.wrapT = THREE.RepeatWrapping;

    const error = this.gpuCompute.init();
    if (error !== null) {
      console.error('GPUComputationRenderer error:', error);
    }

    // --- Render mesh (instanced points) ---
    this.buildRenderMesh();

    this.lastTime = 0;

    // Auto-pulse every 4-8s (simulates neural activity)
    this.nextPulse = 3 + Math.random() * 5;
  }

  fillPositionTexture(tex) {
    const data = tex.image.data;
    for (let i = 0; i < data.length; i += 4) {
      const angle = Math.random() * Math.PI * 2;
      const angle2 = Math.random() * Math.PI;
      const r = 15 + Math.random() * 35;
      data[i]     = Math.cos(angle) * Math.sin(angle2) * r;       // x
      data[i + 1] = -10 + Math.cos(angle2) * r * 0.6;            // y (below fox)
      data[i + 2] = Math.sin(angle) * Math.sin(angle2) * r;       // z
      data[i + 3] = 2 + Math.random() * 4;                        // life
    }
  }

  fillVelocityTexture(tex) {
    const data = tex.image.data;
    for (let i = 0; i < data.length; i += 4) {
      data[i]     = (Math.random() - 0.5) * 2;
      data[i + 1] = (Math.random() - 0.5) * 2;
      data[i + 2] = (Math.random() - 0.5) * 2;
      data[i + 3] = 1; // mass
    }
  }

  buildRenderMesh() {
    // UV references for looking up position in texture
    const uvs = new Float32Array(this.count * 2);
    for (let j = 0; j < this.SIZE; j++) {
      for (let i = 0; i < this.SIZE; i++) {
        const idx = j * this.SIZE + i;
        uvs[idx * 2]     = (i + 0.5) / this.SIZE;
        uvs[idx * 2 + 1] = (j + 0.5) / this.SIZE;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.count * 3), 3)); // dummy
    geo.setAttribute('aRef', new THREE.BufferAttribute(uvs, 2));

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        texturePosition: { value: null },
        textureVelocity: { value: null },
        uTime: { value: 0 },
        uPulseTime: { value: -999 },
        uAudioBass: { value: 0 },
        uAudioEnergy: { value: 0 },
      },
      vertexShader: /* glsl */`
        attribute vec2 aRef;
        uniform sampler2D texturePosition;
        uniform sampler2D textureVelocity;
        uniform float uTime;
        uniform float uAudioBass;
        uniform float uAudioEnergy;
        varying float vLife;
        varying float vSpeed;
        varying float vLowerTaper;
        varying vec3 vColor;

        void main() {
          vec4 pos = texture2D(texturePosition, aRef);
          vec4 vel = texture2D(textureVelocity, aRef);
          float speed = length(vel.xyz);

          vLife = clamp(pos.w / 6.0, 0.0, 1.0);
          vSpeed = min(speed / 30.0, 1.0);
          float lowerDepth = clamp((-pos.y - 120.0) / 220.0, 0.0, 1.0);
          vLowerTaper = mix(1.0, 0.42, lowerDepth);

          // Color gradient: cyan → magenta → gold when audio drives
          vec3 cyan = vec3(0.0, 0.9, 0.95);
          vec3 magenta = vec3(0.9, 0.1, 0.8);
          vec3 gold = vec3(1.0, 0.75, 0.2);
          vec3 white = vec3(1.0);
          vColor = mix(cyan, magenta, vSpeed);
          // Shift toward gold/warm when bass hits
          vColor = mix(vColor, gold, 0.04);
          vColor = mix(vColor, white, clamp(vSpeed * vSpeed, 0.0, 1.0));

          vec4 mvPos = modelViewMatrix * vec4(pos.xyz, 1.0);
          float size = (0.8 + speed * 0.035) * vLife * vLowerTaper;
          gl_PointSize = size * (300.0 / -mvPos.z);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */`
        varying float vLife;
        varying float vSpeed;
        varying float vLowerTaper;
        varying vec3 vColor;

        void main() {
          float dist = length(gl_PointCoord - 0.5) * 2.0;
          if (dist > 1.0) discard;

          // Soft radial glow
          float core = exp(-dist * dist * 6.0);
          float halo = exp(-dist * dist * 1.5);
          float alpha = (core * 0.45 + halo * 0.22) * vLife * vLowerTaper * (0.2 + vSpeed * 0.3);

          // Emissive boost at high speed
          vec3 col = vColor * (1.0 + vSpeed * 1.5);

          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.points = new THREE.Points(geo, mat);
    scene.add(this.points);
  }

  triggerPulse(origin) {
    const t = performance.now() * 0.001;
    this.pulseTime = t;
    this.pulseOrigin.copy(origin || new THREE.Vector3(0, 10, 0));
    this.velVar.material.uniforms.uPulseTime.value = t;
    this.velVar.material.uniforms.uPulseOrigin.value.copy(this.pulseOrigin);
    this.points.material.uniforms.uPulseTime.value = t;
  }

  update(time, scrollProgress, audioBass, audioMid, audioHigh) {
    // Delta time
    const delta = Math.min(time - this.lastTime, 0.05);
    this.lastTime = time;

    // Scroll velocity
    const scrollDelta = scrollProgress - this.prevScroll;
    this.prevScroll = scrollProgress;
    this.scrollSpeed += (scrollDelta * 60 - this.scrollSpeed) * 0.1;

    // --- PERFORMANCE: Reuse Vector3 instead of allocating each frame ---
    const mouse3D = this.velVar.material.uniforms.uMouse3D.value;
    mouse3D.set(
      mouse.sx * 50,
      -10 + mouse.sy * 30,
      20
    );

    // Auto neural pulse
    this.nextPulse -= delta;
    if (this.nextPulse <= 0) {
      // --- PERFORMANCE: Reuse pulse origin vector ---
      this.pulseOrigin.set(
        (Math.random() - 0.5) * 10,
        -10 + (Math.random() - 0.5) * 30,
        (Math.random() - 0.5) * 10
      );
      this.triggerPulse(this.pulseOrigin);
      this.nextPulse = 4 + Math.random() * 6;
    }

    // Set uniforms
    this.posVar.material.uniforms.uTime.value = time;
    this.posVar.material.uniforms.uDelta.value = delta;
    // Keep audio out of particle motion; music only affects rendered point size.
    this.posVar.material.uniforms.uMorphStrength.value += (0 - this.posVar.material.uniforms.uMorphStrength.value) * 0.08;
    this.velVar.material.uniforms.uTime.value = time;
    this.velVar.material.uniforms.uDelta.value = delta;
    this.velVar.material.uniforms.uScrollWind.value = this.scrollSpeed;
    this.velVar.material.uniforms.uAudioBass.value = 0;
    this.velVar.material.uniforms.uAudioMid.value = 0;
    this.velVar.material.uniforms.uAudioHigh.value = 0;

    // Compute
    this.gpuCompute.compute();

    // Update render mesh texture refs
    this.points.material.uniforms.texturePosition.value =
      this.gpuCompute.getCurrentRenderTarget(this.posVar).texture;
    this.points.material.uniforms.textureVelocity.value =
      this.gpuCompute.getCurrentRenderTarget(this.velVar).texture;
    this.points.material.uniforms.uTime.value = time;
    this.points.material.uniforms.uAudioBass.value = 0;
    this.points.material.uniforms.uAudioEnergy.value = 0;
  }
}

function scheduleNonCriticalSceneInit(callback) {
  if ('requestIdleCallback' in window) {
    return window.requestIdleCallback(callback, { timeout: 1200 });
  }
  return window.setTimeout(callback, 180);
}

function disposeNewSceneTexture(texture) {
  if (texture && texture.isTexture && typeof texture.dispose === 'function') texture.dispose();
}

function disposeNewSceneMaterial(material) {
  if (Array.isArray(material)) {
    material.forEach(disposeNewSceneMaterial);
    return;
  }
  if (!material) return;
  Object.values(material).forEach(disposeNewSceneTexture);
  if (typeof material.dispose === 'function') material.dispose();
}

function disposeNewSceneGeometry(geometry) {
  if (geometry && typeof geometry.dispose === 'function') geometry.dispose();
}

function disposeNewSceneObject(object) {
  if (!object) return;
  object.traverse((child) => {
    disposeNewSceneGeometry(child.geometry);
    disposeNewSceneMaterial(child.material);
  });
}

function isAbstractBackgroundEnabled() {
  return SCENE_CONFIG.enableAbstractBackground
    && !isMobile
    && !prefersReducedMotion
    && !SCENE_CONFIG.lowPowerMode;
}

class AbstractBackgroundShader {
  constructor() {
    this.uniforms = {
      uTime: { value: 0 },
      uMouse: { value: new THREE.Vector2(0, 0) },
      uResolution: { value: new THREE.Vector2(
        initialRenderViewport.width,
        initialRenderViewport.height,
      ) },
      uScroll: { value: 0 },
    };

    const geo = new THREE.PlaneGeometry(2.4, 2.4, 64, 64);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */`
        uniform float uTime;
        uniform vec2 uMouse;
        uniform float uScroll;
        varying vec2 vUv;
        varying float vEdge;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
            mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        void main() {
          vUv = uv;
          vec2 pos = position.xy;
          float n1 = noise(pos * 2.0 + vec2(uTime * 0.04, -uScroll * 0.7));
          float n2 = noise(pos.yx * 2.8 - vec2(uTime * 0.03, uScroll * 0.5));
          vec2 displacement = vec2(n1 - 0.5, n2 - 0.5) * 0.025;
          float centerFalloff = 1.0 - smoothstep(0.0, 1.0, length(vUv - 0.5) * 2.0);
          pos += displacement + uMouse * 0.012 * centerFalloff;
          vEdge = smoothstep(0.2, 1.0, length(vUv - 0.5) * 2.0);
          gl_Position = vec4(pos, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */`
        uniform float uTime;
        uniform vec2 uMouse;
        uniform vec2 uResolution;
        uniform float uScroll;
        varying vec2 vUv;
        varying float vEdge;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(269.5, 183.3))) * 43758.5453123);
        }

        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
            mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        float fbm(vec2 p) {
          float value = 0.0;
          float amplitude = 0.5;
          for (int i = 0; i < 4; i++) {
            value += noise(p) * amplitude;
            p *= 2.03;
            amplitude *= 0.5;
          }
          return value;
        }

        void main() {
          vec2 aspect = vec2(uResolution.x / max(uResolution.y, 1.0), 1.0);
          vec2 p = (vUv - 0.5) * aspect;
          vec2 mouseDrift = uMouse * 0.08;
          float flow = fbm(p * 2.0 + mouseDrift + vec2(uTime * 0.035, -uScroll * 0.65));
          float detail = fbm(p * 5.0 - mouseDrift + vec2(-uTime * 0.025, uTime * 0.015));
          float ribbon = smoothstep(0.42, 0.0, abs(sin((p.x * 1.3 + p.y * 0.7 + flow * 0.55 + uScroll * 0.45) * 3.14159)));

          vec3 deep = vec3(0.012, 0.018, 0.034);
          vec3 teal = vec3(0.0, 0.22, 0.26);
          vec3 violet = vec3(0.16, 0.11, 0.30);
          vec3 frost = vec3(0.52, 0.74, 0.82);
          vec3 color = mix(deep, teal, flow * 0.55);
          color = mix(color, violet, detail * 0.32);
          color += frost * ribbon * 0.07;

          float fresnelEdge = pow(vEdge, 2.3) * 0.12;
          color += mix(violet, teal, flow) * fresnelEdge;
          color *= 0.78 + (1.0 - smoothstep(0.1, 1.2, length(p))) * 0.12;
          gl_FragColor = vec4(color, 1.0);
        }
      `,
      depthWrite: false,
      depthTest: false,
    });

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000;
    this.mesh.visible = isAbstractBackgroundEnabled();
    scene.add(this.mesh);
  }

  setEnabled(enabled) {
    if (this.mesh) this.mesh.visible = !!enabled;
  }

  resize(width, height) {
    this.uniforms.uResolution.value.set(width, height);
  }

  update(time, pointer, scrollValue) {
    if (!this.mesh || !this.mesh.visible) return;
    this.uniforms.uTime.value = time;
    this.uniforms.uMouse.value.set(pointer.x, pointer.y);
    this.uniforms.uScroll.value = scrollValue;
  }

  dispose() {
    if (!this.mesh) return;
    scene.remove(this.mesh);
    disposeNewSceneObject(this.mesh);
    this.mesh = null;
  }
}

// ---- BACKGROUND PARTICLES ----
class BackgroundField {
  constructor(count) {
    count = count || 2500;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 400;
      positions[i * 3 + 1] = (Math.random() - 0.5) * 400;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 300 - 100;
      const c = new THREE.Color().setHSL(0.6 + Math.random() * 0.15, 0.4, 0.35);
      colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uAudioEnergy: { value: 0 },
      },
      vertexShader: /* glsl */`
        attribute vec3 color;
        varying vec3 vColor;
        uniform float uAudioEnergy;
        void main() {
          vColor = color;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          float size = 1.2 * (300.0 / -mvPos.z);
          gl_PointSize = size;
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */`
        varying vec3 vColor;
        uniform float uAudioEnergy;
        void main() {
          float dist = length(gl_PointCoord - 0.5) * 2.0;
          if (dist > 1.0) discard;
          float alpha = 0.28 * (1.0 - dist * dist);
          gl_FragColor = vec4(vColor, alpha);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.points = new THREE.Points(geo, mat);
    scene.add(this.points);
  }

  update(time) {
    this.points.rotation.y = time * 0.005;
    this.points.material.uniforms.uAudioEnergy.value = 0;
  }
}

// ---- CAMERA DOLLY-IN ----
let cameraZ = 75;
const cameraTargetZ = 50;
let dollyProgress = 0;

function updateCameraDolly() {
  if (dollyProgress < 1) {
    dollyProgress += 0.003;
    const eased = 1 - Math.pow(1 - Math.min(dollyProgress, 1), 3);
    cameraZ = 75 - (75 - cameraTargetZ) * eased;
  }
}

// ---- LOADER PROGRESS ----
const loaderFill = document.querySelector('.loader-fill');
const loaderText = document.querySelector('.loader-text');
let loadSteps = 0;
const totalSteps = 8; // settings, fox, model-arrived, volumetric, spine, bubbles, bg, gpu

function updateLoader(label) {
  loadSteps++;
  const pct = Math.min((loadSteps / totalSteps) * 100, 100);
  if (loaderFill) {
    loaderFill.style.animation = 'none';
    loaderFill.style.width = pct + '%';
  }
  if (loaderText) loaderText.textContent = label || 'LOADING';
}

function hideLoader() {
  const loader = document.getElementById('loader');
  if (loader) {
    loader.classList.add('hidden');
    setTimeout(() => { loader.style.display = 'none'; }, 800);
  }
}

// How long the loader may wait for the heavy scene assets before giving up and
// revealing the page anyway. The fox model is measured in megabytes and lives
// on the same connection as everything else, so this has to be generous -- but
// a loading screen that can never be dismissed is a worse failure than a pop,
// so it is bounded.
const CRITICAL_ASSET_TIMEOUT_MS = 8000;

// Minimum time the loader stays up. Preserves the original pacing on a warm
// cache, where the assets resolve almost immediately and hiding instantly would
// read as a flash rather than a transition.
const LOADER_MIN_VISIBLE_MS = 400;

// Wait for the assets that actually determine whether the page looks finished.
//
// This replaces a bare `setTimeout(hideLoader, 400)`. That timer was the whole
// bug behind the "fox pops in" defect: the loader was never connected to asset
// loading at all, so it hid 400 ms in while the model was still downloading,
// and 'MODEL READY' was reported at construction time rather than on load.
//
// Guarantees: resolves after at least LOADER_MIN_VISIBLE_MS, and after at most
// CRITICAL_ASSET_TIMEOUT_MS, whatever the assets do. Rejections cannot escape,
// so one failed texture cannot strand the loader.
function whenCriticalAssetsReady(assets) {
  const pending = (assets || []).filter((a) => a && typeof a.then === 'function');
  const settled = Promise.allSettled(pending);
  const timeout = new Promise((resolve) => setTimeout(resolve, CRITICAL_ASSET_TIMEOUT_MS));
  const floor = new Promise((resolve) => setTimeout(resolve, LOADER_MIN_VISIBLE_MS));
  return Promise.all([floor, Promise.race([settled, timeout])]);
}

// ---- INIT & ANIMATE ----
let fox, spine, bubbles, bgField, volumetric, spineFlow, gpuParticles, helixDust, jellySwarm, abstractBackground, gaiaTree;
let scrollProgress = 0;
let scroll01 = 0;
let smoothScroll = 0;
let scrollVelocity = 0;
let sceneInitialized = false;

const sceneThemeObserver = new MutationObserver((records) => {
  if (!records.some((record) => record.attributeName === 'data-theme')) return;
  if (reconcileSceneTheme()) renderReducedMotionThemeFrame();
});
sceneThemeObserver.observe(document.documentElement, {
  attributes: true,
  attributeFilter: ['data-theme'],
});

async function init() {
  updateLoader('CONNECTING');

  // Fetch model settings from server
  let mainModel = '';
  let spineModel = '';
  let siteTheme = 'dark';
  let instanceThemeId = 'frost';
  let glowingEyes = true;
  let modelTexture = '';
  try {
    const res = await fetch('/api/settings/public');
    if (res.ok) {
      const settings = await res.json();
      if (settings.mainModel != null) mainModel = settings.mainModel;
      if (settings.spineModel != null) spineModel = settings.spineModel;
      siteTheme = settings.theme || 'dark';
      instanceThemeId = settings.instancePresentation?.design?.themeId || 'frost';
      glowingEyes = settings.glowingEyes !== false;
      if (settings.modelTexture) modelTexture = settings.modelTexture;
    }
  } catch (e) { /* use defaults */ }
  updateLoader('SETTINGS LOADED');

  // The server value is a default, not an override. The anti-flicker script and
  // theme manager both give a saved preference priority, so the WebGL clear
  // colour must resolve through the same authority or it can paint a dark scene
  // behind light-theme text until another subsystem happens to correct it.
  const storedTheme = localStorage.getItem('snfx-theme');
  const resolvedTheme = window.SNFXTheme
    ? window.SNFXTheme.resolvePreference(storedTheme, siteTheme)
    : (() => {
        const pref = ['dark', 'light', 'auto'].includes(storedTheme) ? storedTheme : siteTheme;
        return pref === 'auto'
          ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
          : pref;
      })();

  // Apply theme
  document.documentElement.setAttribute('data-theme', resolvedTheme);

  // Apply theme to 3D scene
  if (resolvedTheme === 'light') {
    renderer.setClearColor(0xdce3ed);
    scene.fog = new THREE.FogExp2(0xdce3ed, 0.0025);
  }

  // ---- Build scene objects with progress ----
  if (!isAdminPage) {
    fox = new ArcticFox();
    applyResponsiveHeroComposition();
    fox.glowingEyesEnabled = glowingEyes;
    const useProceduralTree = instanceThemeId === 'gaia' && !mainModel;
    if (useProceduralTree) {
      fox.group.visible = false;
      gaiaTree = buildProceduralGaiaTree();
      scene.add(gaiaTree);
    } else if (mainModel) {
      fox.loadModel(mainModel);
    }
    if (modelTexture) {
      fox.applyTexture(modelTexture);
    }

    // Add model glow for light mode (created once, toggled via theme event)
    // Initialize glow/vapor for the current theme
    setThemeEffects(resolvedTheme);
    // 'MODEL READY' used to be reported here, at construction time, which was
    // simply untrue -- the download had barely started. Report it when the
    // model has actually arrived so the progress bar means something.
    updateLoader('MODEL');
    if (fox.ready) fox.ready.then(() => updateLoader('MODEL READY'));

    if (!isMobile) {
      volumetric = new VolumetricBacklight();
      // Start volumetric invisible
      volumetric.group.visible = false;
    }
    updateLoader('LIGHTING');

    spine = new DigitalSpine();
    if (spineModel) {
      spine.loadModel(spineModel);
    } else {
      spine.buildNervousSystem();
    }
    updateLoader('NERVOUS SYSTEM');
  } else {
    updateLoader('ADMIN BACKGROUND');
  }

  bubbles = new OxygenBubbles();
  bgField = new BackgroundField(isMobile ? 800 : 2500);
  scheduleNonCriticalSceneInit(() => {
    if (isAbstractBackgroundEnabled() && !abstractBackground) {
      abstractBackground = new AbstractBackgroundShader();
      applySceneConfig();
    }
  });
  jellySwarm = new JellyfishSwarm(isMobile ? 4 : 8);
  updateLoader('ENVIRONMENT');

  // Create spine flow particles if nervous system is active
  if (spine && spine.spineCurve) {
    spineFlow = new SpineFlowParticles(spine.spineCurve, isMobile ? 600 : 1600, spine.strandBCurve);
    helixDust = new HelixDustCloud(spine.spineCurve, spine.strandBCurve);
  }

  // Parent spine, flow particles, and dust under fox group so they rotate together
  if (fox && spine) fox.group.add(spine.group);
  if (fox && spineFlow) fox.group.add(spineFlow.mesh);
  if (fox && helixDust) fox.group.add(helixDust.points);

  // GPU reactive particle layer (skip on mobile or without float texture support)
  if (!isAdminPage && ENABLE_GPU_REACTIVE_PARTICLES && !isMobile && hasFloat) {
    try {
      gpuParticles = new GPUReactiveParticles();
    } catch (e) {
      console.warn('[scene] GPUReactiveParticles unavailable:', e.message);
    }
  }
  updateLoader('PARTICLES');

  // Scroll tracking
  // --- PERFORMANCE: Use passive scroll listener ---
  window.addEventListener('scroll', () => {
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    scrollProgress = window.scrollY / maxScroll;
    scroll01 = THREE.MathUtils.clamp(scrollProgress || 0, 0, 1);
  }, { passive: true });

  // --- PERFORMANCE: Debounced resize handler ---
  let resizeTimeout;
  window.addEventListener('resize', () => {
    if (resizeTimeout) clearTimeout(resizeTimeout);
    resizeTimeout = setTimeout(() => {
      const { width: w, height: h } = renderViewportSize();
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      composer.setSize(w, h);
      bloom.resolution.set(w, h);
      if (abstractBackground) abstractBackground.resize(w, h);
      applyResponsiveHeroComposition();
    }, 100);
  });

  updateLoader('READY');

  // Hide the loader once the heavy assets are genuinely on screen, not on a
  // fixed timer. See whenCriticalAssetsReady() for the bounds.
  const criticalAssets = fox ? [fox.ready, fox.textureReady] : [];
  sceneInitialized = true;

  // ---- ACCESSIBILITY: Reduced motion — render one static frame, no animation loop ----
  if (prefersReducedMotion) {
    // The single frame has to be rendered AFTER the model exists, otherwise the
    // one and only frame these users ever get is the one without the fox in it.
    whenCriticalAssetsReady(criticalAssets).then(() => {
      hideLoader();
      reconcileSceneTheme();
      composer.render();
    });
    return;
  }

  whenCriticalAssetsReady(criticalAssets).then(() => {
    if (volumetric) volumetric.group.visible = true;
    composer.render();
    hideLoader();
  });

  animate();
}

// ---- PERFORMANCE: Pause rendering when tab is hidden ----
let animationPaused = false;
document.addEventListener('visibilitychange', () => {
  animationPaused = document.hidden;
});

let animationFrameId = 0;
function cancelSceneAnimationFrame() {
  if (!animationFrameId) return;
  cancelAnimationFrame(animationFrameId);
  animationFrameId = 0;
}

function restartSceneAnimationFrame() {
  if (!animationFrameId && sceneInitialized && !prefersReducedMotion && !animationPaused && !contextLost) animate();
}

window.addEventListener('pagehide', cancelSceneAnimationFrame);
window.addEventListener('pageshow', restartSceneAnimationFrame);

// ---- PERFORMANCE: FPS monitoring + adaptive quality ----
let fpsFrameCount = 0;
let fpsLastTime = performance.now();
let currentFps = 60;
let qualityLevel = 2; // 0=low, 1=medium, 2=high
const FPS_LOW_THRESHOLD = 25;
const FPS_RECOVER_THRESHOLD = 50;
const FPS_SAMPLE_MS = 1500;

function applySceneConfig() {
  const heavyEffectsEnabled = !SCENE_CONFIG.lowPowerMode;
  SCENE_CONFIG.profile = SCENE_CONFIG.lowPowerMode ? 'low-power' : 'full';
  if (bloom) bloom.enabled = SCENE_CONFIG.postProcessing.bloom && heavyEffectsEnabled;
  if (chromaPass) chromaPass.enabled = SCENE_CONFIG.postProcessing.rgbShift && heavyEffectsEnabled;
  colorPass.enabled = SCENE_CONFIG.postProcessing.colorCorrection;
  filmPass.enabled = SCENE_CONFIG.postProcessing.grain && heavyEffectsEnabled;
  vignettePass.enabled = SCENE_CONFIG.postProcessing.vignette;
  renderer.shadowMap.enabled = heavyEffectsEnabled;
  if (abstractBackground) abstractBackground.setEnabled(isAbstractBackgroundEnabled());
}

function setSceneLowPowerMode(fpsLowPowerMode) {
  const nextLowPowerMode = lowPowerProfile || !!fpsLowPowerMode;
  if (SCENE_CONFIG.lowPowerMode === nextLowPowerMode) return;
  SCENE_CONFIG.lowPowerMode = nextLowPowerMode;
  applySceneConfig();
}

function checkFpsAndAdapt() {
  const now = performance.now();
  if (now - fpsLastTime < FPS_SAMPLE_MS) return;
  const elapsed = (now - fpsLastTime) / 1000;
  currentFps = fpsFrameCount / elapsed;
  fpsFrameCount = 0;
  fpsLastTime = now;
  setSceneLowPowerMode(currentFps < FPS_LOW_THRESHOLD);

  if (currentFps < FPS_LOW_THRESHOLD && qualityLevel > 0) {
    qualityLevel--;
    applyQualityPreset(qualityLevel);
  } else if (currentFps > FPS_RECOVER_THRESHOLD && qualityLevel < 2) {
    qualityLevel++;
    applyQualityPreset(qualityLevel);
  }
}

function applyQualityPreset(level) {
  switch (level) {
    case 0: // Low — disable expensive effects
      if (bloom) bloom.strength = 0;
      if (chromaPass) chromaPass.enabled = false;
      if (jellySwarm) jellySwarm.group.visible = false;
      if (helixDust) helixDust.points.visible = false;
      renderer.setPixelRatio(1);
      break;
    case 1: // Medium — reduce bloom, keep core visuals
      if (bloom) bloom.strength = 0.15;
      if (chromaPass) chromaPass.enabled = false;
      if (jellySwarm) jellySwarm.group.visible = true;
      if (helixDust) helixDust.points.visible = false;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
      break;
    case 2: // High — full quality
      if (bloom) bloom.strength = isMobile ? 0.2 : 0.35;
      if (chromaPass) chromaPass.enabled = true;
      if (jellySwarm) jellySwarm.group.visible = true;
      if (helixDust) helixDust.points.visible = true;
      renderer.setPixelRatio(pixelRatio);
      break;
  }
  applySceneConfig();
}

function animate() {
  animationFrameId = requestAnimationFrame(animate);
  if (animationPaused || contextLost) return;
  reconcileSceneTheme();
  fpsFrameCount++;
  checkFpsAndAdapt();
  const time = performance.now() * 0.001;
  scrollVelocity = scroll01 - smoothScroll;
  smoothScroll += scrollVelocity * SCENE_CONFIG.scroll.damping;

  // ---- Audio reactivity ----
  const audio = window.snfxAudio;
  let audioBass = 0, audioMid = 0, audioHigh = 0, audioEnergy = 0;
  if (audio && audio.isPlaying) {
    audio.update();
    audioBass = audio.bass;
    audioMid = audio.mid;
    audioHigh = audio.high;
    audioEnergy = audio.energy;
  }

  // Smooth mouse
  mouse.sx += (mouse.x - mouse.sx) * 0.03;
  mouse.sy += (mouse.y - mouse.sy) * 0.03;

  // ---- Smooth camera path along spine ----
  updateCameraDolly();

  if (scrollProgress < 0.02) {
    // Hero: standard dolly-in with parallax
    const narrow = window.innerWidth <= 768;
    camera.position.x += ((narrow ? mouse.sx * 4 : mouse.sx * 15) - camera.position.x) * 0.02;
    camera.position.y += ((narrow ? 5 : 10) + mouse.sy * (narrow ? 3 : 10) - camera.position.y) * 0.03;
    camera.position.z = cameraZ;
    camera.lookAt(narrow ? 4 : 0, narrow ? 0 : 5, 0);
  } else if (spine && spine.spineCurve && scrollProgress < 0.95) {
    // Follow spine path as user scrolls
    const spineT = Math.min((scrollProgress - 0.02) / 0.93, 1); // 0→1 over scroll 2%→95%
    const easedT = spineT * spineT * (3 - 2 * spineT);

    // Camera orbits around the spine at a distance
    const spinePoint = spine.spineCurve.getPoint(Math.min(easedT, 1));
    const spineY = spinePoint.y + 10; // offset to spine group position
    const orbitAngle = easedT * Math.PI * 0.3; // subtle orbit

    const camDist = cameraZ - easedT * 15; // move closer as scrolling
    const targetX = Math.sin(orbitAngle) * camDist * 0.15 + mouse.sx * 10;
    const targetY = 10 + spineY * 0.3 + mouse.sy * 5;
    const targetZ = Math.cos(orbitAngle) * camDist;

    camera.position.x += (targetX - camera.position.x) * 0.04;
    camera.position.y += (targetY - camera.position.y) * 0.04;
    camera.position.z += (targetZ - camera.position.z) * 0.04;

    const lookY = 5 + spineY * 0.25;
    camera.lookAt(0, lookY, 0);
  } else {
    // Below spine: standard scroll parallax
    camera.position.x += (mouse.sx * 15 - camera.position.x) * 0.02;
    camera.position.y += (10 + mouse.sy * 10 - scrollProgress * 60 - camera.position.y) * 0.03;
    camera.position.z = cameraZ - scrollProgress * 30;
    camera.lookAt(0, 5 - scrollProgress * 40, 0);
  }

  // Update all
  if (fox) fox.update(time);
  if (gaiaTree) gaiaTree.rotation.y = Math.sin(time * 0.12) * 0.025;
  if (modelGlow && modelGlow.visible) {
    modelGlow.children.forEach(m => { m.material.uniforms.uTime.value = time; });
  }
  if (modelVapor && modelVapor.visible) {
    for (const wisp of modelVapor.children) {
      wisp.userData.angle += wisp.userData.speed * 0.1;
      wisp.position.x = Math.cos(wisp.userData.angle) * wisp.userData.radius;
      wisp.position.z = Math.sin(wisp.userData.angle) * wisp.userData.radius;
      wisp.position.y = wisp.userData.yBase + Math.sin(time * 0.4 + wisp.userData.angle) * 1.5;
      wisp.rotation.y = wisp.userData.angle + Math.PI / 2;
      wisp.material.uniforms.uTime.value = time;
    }
  }
  if (volumetric) volumetric.update(time);
  if (spine) spine.update(time);
  if (spineFlow) spineFlow.update(time, scrollProgress, audioBass);
  if (helixDust) helixDust.update(time);
  if (gpuParticles) gpuParticles.update(time, scrollProgress, audioBass, audioMid, audioHigh);
  bubbles.update(time, audioMid);
  bgField.update(time);
  if (abstractBackground) abstractBackground.update(time, mouse, smoothScroll);
  if (jellySwarm) jellySwarm.update(time, audioBass);

  // Audio-reactive post-processing
  const baseBloom = isMobile ? 0.2 : 0.35;
  bloom.strength = baseBloom + audioBass * 0.4;
  if (chromaPass) {
    chromaPass.uniforms.uOffset.value = 0.003 + audioEnergy * 0.004;
  }

  // Update film grain time uniform
  filmPass.uniforms.uTime.value = time;

  composer.render();
}

// Wait for DOM then init
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
