// ============================================
// FoxHead.js â€” Crystalline arctic fox head from image
// Textured plane with transparency shader
// ============================================

import * as THREE from 'three';

/* ---- colour palette (arctic / ice) ---- */
const C = {
  glow:     0x80eeff,
  spike:    0x40d0ff,
  spikeTip: 0xaaeeff,
  eyeIris:  0x50d8ff,
  edge:     0x50d8ff,
};

/* ---- white-background removal (pre-process on canvas) ---- */

function removeWhiteBackground(image) {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const px = data.data;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i], g = px[i + 1], b = px[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum > 210) {
      // fully transparent for near-white
      px[i + 3] = 0;
    } else if (lum > 180) {
      // soft feather for light grays
      px[i + 3] = Math.round(((210 - lum) / 30) * 255);
    }
  }
  ctx.putImageData(data, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ======================================================
   AMBIENT PARTICLES (floating around the head)
   ====================================================== */

function createAmbientParticles(group) {
  const pts = [];
  for (let i = 0; i < 350; i++) {
    const a1 = Math.random() * Math.PI * 2;
    const a2 = Math.random() * Math.PI;
    const r = 20 + Math.random() * 25;
    pts.push(
      Math.cos(a1) * Math.sin(a2) * r,
      Math.cos(a2) * r * 0.8,
      Math.sin(a1) * Math.sin(a2) * r,
    );
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const dots = new THREE.Points(geo, new THREE.PointsMaterial({
    color: C.glow, size: 0.2, transparent: true, opacity: 0.4,
    blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
  }));
  group.add(dots);
  return dots;
}

/* ======================================================
   GLOW HALO (soft additive disc behind the head)
   ====================================================== */

function createGlowHalo(group) {
  const haloGeo = new THREE.PlaneGeometry(50, 50);
  const haloMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uColor: { value: new THREE.Color(0x1a4060) },
      uOpacity: { value: 0.25 },
    },
    vertexShader: /* glsl */`
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        float d = distance(vUv, vec2(0.5));
        float a = smoothstep(0.5, 0.05, d) * uOpacity;
        gl_FragColor = vec4(uColor, a);
      }
    `,
  });
  const halo = new THREE.Mesh(haloGeo, haloMat);
  halo.position.z = -2;
  group.add(halo);
}

/* ======================================================
   MAIN EXPORT â€” createMesh()
   ====================================================== */

export function createMesh(imagePath = '/images/fox-head-3d.png') {
  const group = new THREE.Group();

  // ---- Load image, remove white bg, create texture ----
  const planeH = 38;
  const planeW = planeH * 0.78;
  const planeGeo = new THREE.PlaneGeometry(planeW, planeH);

  const material = new THREE.MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    opacity: 1.0,
  });

  const headMesh = new THREE.Mesh(planeGeo, material);
  group.add(headMesh);

  // Load image and process transparency
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    const tex = removeWhiteBackground(img);
    material.map = tex;
    material.needsUpdate = true;
  };
  img.src = imagePath;

  // ---- Glow halo behind ----
  createGlowHalo(group);

  // ---- Eye glow lights (approximate eye positions on the image) ----
  const eyeL = new THREE.Group();
  const eyeR = new THREE.Group();

  const eyeLightL = new THREE.PointLight(C.eyeIris, 2.5, 18);
  eyeLightL.position.set(0, 0, 2);
  eyeL.add(eyeLightL);
  eyeL.userData.eyeLight = eyeLightL;
  eyeL.position.set(-4.5, 2.5, 1);
  group.add(eyeL);

  const eyeLightR = new THREE.PointLight(C.eyeIris, 2.5, 18);
  eyeLightR.position.set(0, 0, 2);
  eyeR.add(eyeLightR);
  eyeR.userData.eyeLight = eyeLightR;
  eyeR.position.set(4.5, 2.5, 1);
  group.add(eyeR);

  // ---- Ambient particles ----
  const ambientDots = createAmbientParticles(group);

  // ---- Scale & position (same as procedural version) ----
  group.scale.setScalar(0.5);

  // Provide dummy ear refs so scene.js doesn't break
  const earL = new THREE.Group();
  const earR = new THREE.Group();

  return { group, headMesh, earL, earR, eyeL, eyeR, ambientDots };
}

