import * as THREE from 'three';
import { natureParticleOpacity } from './nature-root-journey.js?v=3';

export function usesSpaceGalaxyJourney(themeId, filename) {
  return themeId === 'space' && filename === 'space.glb';
}

const rotationSpeeds = {
  CORE_ROTATION: 0.055, INNER_ROTATION: 0.042, MID_ROTATION: 0.03, OUTER_ROTATION: 0.019,
  VORTEX_LOWER: 0.085, VORTEX_MIDDLE: 0.062, VORTEX_UPPER: 0.042,
};

function glowMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uScale: { value: 1 } },
    vertexShader: `
      attribute float aSize;
      attribute vec3 aColor;
      attribute float aAlpha;
      uniform float uScale;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vColor = aColor;
        vAlpha = aAlpha;
        vec4 view = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * view;
        gl_PointSize = clamp(aSize * uScale * 180.0 / max(1.0, -view.z), 2.0, 48.0);
      }`,
    fragmentShader: `
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        if (r > 1.0) discard;
        float halo = exp(-r * r * 5.0) * 0.35;
        float core = exp(-r * r * 42.0);
        gl_FragColor = vec4(mix(vColor, vec3(1.0), core * 0.6), (halo + core) * vAlpha);
      }`,
  });
}

function pointsGeometry(positions, colors, sizes, alphas) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aColor', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));
  geometry.setAttribute('aAlpha', new THREE.Float32BufferAttribute(alphas, 1));
  return geometry;
}

export function sampleGalaxyPaths(stars, center) {
  const vortex = stars.filter(star => /^VortexStar_/.test(star.name));
  if (!vortex.length) throw new Error('Galaxy journey requires the supplied vortex stars');
  const bottom = Math.min(...vortex.map(star => star.point.y));
  const top = Math.max(...vortex.map(star => star.point.y));
  const bins = Array.from({ length: 32 }, () => []);
  for (const star of vortex) {
    const bin = Math.min(31, Math.floor((top - star.point.y) / (top - bottom || 1) * 32));
    bins[bin].push(star.point);
  }
  const arms = stars.filter(star => /^ArmStar_/.test(star.name));
  if (!arms.length) throw new Error('Galaxy journey requires the supplied spiral-arm stars');
  return Array.from({ length: 12 }, (_, lane) => {
    const angle = lane * Math.PI / 6;
    const direction = new THREE.Vector2(Math.cos(angle), Math.sin(angle));
    const start = arms.reduce((best, star) =>
      star.point.x * direction.x + star.point.z * direction.y
        > best.x * direction.x + best.z * direction.y ? star.point : best, arms[0].point);
    const points = [start.clone(), start.clone().lerp(center, 0.55), center.clone()];
    for (const bin of bins) {
      if (!bin.length) continue;
      const target = angle + (top - bin[0].y) * 0.24;
      const chosen = bin.reduce((best, point) => {
        const distance = candidate => Math.abs(Math.atan2(
          Math.sin(Math.atan2(candidate.z, candidate.x) - target),
          Math.cos(Math.atan2(candidate.z, candidate.x) - target)));
        return distance(point) < distance(best) ? point : best;
      });
      points.push(chosen.clone());
    }
    return new THREE.CatmullRomCurve3(points, false, 'centripetal').getSpacedPoints(255);
  });
}

export class SpaceGalaxyJourney {
  constructor(model, { mobile = false, reducedMotion = false, texture, clips = [] } = {}) {
    this.model = model;
    this.reducedMotion = reducedMotion;
    this.resources = new Set();
    this.halos = [];
    this.dust = [];
    this.rotations = [];
    model.updateWorldMatrix(true, true);
    const inverse = model.matrixWorld.clone().invert();
    const stars = [];
    const groups = new Map();
    let core;
    model.traverse(node => {
      if (rotationSpeeds[node.name]) this.rotations.push({
        node, initial: node.quaternion.clone(), speed: rotationSpeeds[node.name],
      });
      if (!node.isMesh) return;
      if (/^MASTER_STAR_/.test(node.name)) {
        node.visible = false;
        return;
      }
      const point = node.getWorldPosition(new THREE.Vector3()).applyMatrix4(inverse);
      if (node.name === 'Central_Galactic_Core') core = point;
      if (!/Star_|Central_Galactic_Core/.test(node.name)) return;
      stars.push({ name: node.name, point });
      if (!groups.has(node.parent)) groups.set(node.parent, []);
      groups.get(node.parent).push(node);
    });
    if (!core) throw new Error('Galaxy journey requires the supplied central core');
    this.center = core;
    this.paths = sampleGalaxyPaths(stars, core);
    this.bottom = Math.min(...this.paths.map(points => points.at(-1).y));
    this.radius = Math.max(...stars.filter(star => /^(Arm|Disk|Hero)Star_/.test(star.name))
      .map(star => Math.hypot(star.point.x - core.x, star.point.z - core.z)));
    if (!Number.isFinite(this.radius) || this.radius <= 0) throw new Error('Galaxy disk bounds are invalid');
    if (clips.length) {
      this.mixer = new THREE.AnimationMixer(model);
      clips.forEach(clip => this.mixer.clipAction(clip).play());
    }
    for (const [parent, meshes] of groups) this.batchStars(parent, meshes, !clips.length);
    if (texture) this.addDust(texture);
    this.count = mobile ? 180 : 480;
    this.flowMaterial = glowMaterial();
    this.resources.add(this.flowMaterial);
    this.flow = new THREE.Points(pointsGeometry(new Float32Array(this.count * 3),
      Array.from({ length: this.count }, (_, i) => i % 5 ? [0.36, 0.68, 1] : [0.76, 0.55, 1]).flat(),
      new Float32Array(this.count).fill(0.45), new Float32Array(this.count)), this.flowMaterial);
    this.flow.name = 'space-galaxy-downflow';
    this.flow.frustumCulled = false;
    this.resources.add(this.flow.geometry);
    model.add(this.flow);
    this.update(0);
  }

  batchStars(parent, meshes, instance) {
    const batches = new Map();
    const positions = [], colors = [], sizes = [], alphas = [];
    for (const mesh of meshes) {
      if (Array.isArray(mesh.material)) throw new Error('Galaxy stars require a single material');
      const key = `${mesh.geometry.uuid}:${mesh.material.uuid}`;
      if (!batches.has(key)) batches.set(key, []);
      batches.get(key).push(mesh);
      positions.push(mesh.position.x, mesh.position.y, mesh.position.z);
      const color = mesh.material.emissive || mesh.material.color;
      const brightness = Math.max(color.r, color.g, color.b, 0.001);
      colors.push(color.r / brightness, color.g / brightness, color.b / brightness);
      sizes.push(Math.max(mesh.scale.x, mesh.scale.y, mesh.scale.z) * 22);
      alphas.push(mesh.name === 'Central_Galactic_Core' ? 0.8 : 0.55);
    }
    for (const batch of instance ? batches.values() : []) {
      const original = batch[0];
      const material = original.material.clone();
      if (material.emissive) {
        material.emissive.lerp(new THREE.Color(0.9, 0.96, 1), 0.18);
        material.emissiveIntensity = Math.min(2.4, material.emissiveIntensity);
      }
      material.toneMapped = false;
      const instanced = new THREE.InstancedMesh(original.geometry, material, batch.length);
      instanced.name = `galaxy-stars-${original.material.name}`;
      const starScale = new THREE.Matrix4().makeScale(0.45, 0.45, 0.45);
      batch.forEach((mesh, i) => {
        mesh.updateMatrix();
        instanced.setMatrixAt(i, mesh.name === 'Central_Galactic_Core'
          ? mesh.matrix : mesh.matrix.clone().multiply(starScale));
        mesh.removeFromParent();
      });
      instanced.computeBoundingSphere();
      parent.add(instanced);
      this.resources.add(material);
      this.resources.add({ dispose: () => instanced.dispose() });
    }
    const material = glowMaterial();
    const halo = new THREE.Points(pointsGeometry(positions, colors, sizes, alphas), material);
    halo.frustumCulled = false;
    parent.add(halo);
    this.halos.push(halo);
    this.resources.add(halo.geometry);
    this.resources.add(material);
  }

  addDust(texture) {
    const geometry = new THREE.PlaneGeometry(this.radius * 2.8, this.radius * 2.8);
    const material = new THREE.MeshBasicMaterial({
      map: texture, color: 0xb79cff, transparent: true, opacity: 0.68,
      depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
    });
    this.nebulaDisk = new THREE.Mesh(geometry, material);
    this.nebulaDisk.rotation.x = -Math.PI / 2;
    this.nebulaDisk.position.copy(this.center);
    this.nebulaDisk.position.y -= 0.08;
    this.model.add(this.nebulaDisk);
    this.resources.add(geometry);
    this.resources.add(material);
    for (let i = 0; i < 5; i++) {
      const material = new THREE.SpriteMaterial({
        map: texture, color: i ? (i % 2 ? 0x8b6ee8 : 0x75bfff) : 0xffd7a3,
        transparent: true, opacity: i ? 0.2 : 0.65, depthWrite: false,
        blending: THREE.AdditiveBlending, toneMapped: false,
      });
      const sprite = new THREE.Sprite(material);
      const t = i / 5;
      sprite.position.set(this.center.x, this.center.y + (this.bottom - this.center.y) * t, -0.7);
      const width = this.radius * (i ? 1.1 - t * 0.65 : 0.9);
      sprite.scale.set(width, i ? width * 1.8 : width, 1);
      this.model.add(sprite);
      this.dust.push(sprite);
      this.resources.add(material);
    }
  }

  resize(camera, width, height) {
    this.distance = 52;
    const visibleHeight = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * this.distance;
    this.scale = Math.min(5, visibleHeight * width / height * 0.8 / (this.radius * 2));
    this.model.scale.setScalar(this.scale);
    this.model.position.copy(this.center).multiplyScalar(-this.scale);
    this.model.parent.position.set(0, 0, 0);
    this.model.parent.rotation.set(0, 0, 0);
    for (const halo of this.halos) halo.material.uniforms.uScale.value = this.scale;
    this.flowMaterial.uniforms.uScale.value = this.scale;
  }

  follow(camera, progress) {
    const t = Math.max(0, Math.min(1, progress));
    const y = (this.bottom - this.center.y) * this.scale * t;
    camera.position.set(0, y + this.distance * 0.36, this.distance);
    camera.lookAt(0, y, 0);
  }

  update(time) {
    const elapsed = this.reducedMotion ? 0 : time;
    if (this.mixer) this.mixer.setTime(elapsed);
    else for (const { node, initial, speed } of this.rotations) {
      node.quaternion.copy(initial).multiply(new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0), elapsed * speed));
    }
    const positions = this.flow.geometry.attributes.position;
    const alphas = this.flow.geometry.attributes.aAlpha;
    const point = new THREE.Vector3();
    for (let i = 0; i < this.count; i++) {
      const phase = (i / this.count + elapsed / (22 + i % 9)) % 1;
      const path = this.paths[i % this.paths.length];
      const index = phase * (path.length - 1), low = Math.floor(index);
      point.copy(path[low]).lerp(path[Math.min(low + 1, path.length - 1)], index - low);
      positions.setXYZ(i, point.x, point.y, point.z);
      alphas.setX(i, natureParticleOpacity(phase) * 0.7);
    }
    positions.needsUpdate = true;
    alphas.needsUpdate = true;
    this.dust.forEach((sprite, i) => {
      sprite.material.rotation = elapsed * (i % 2 ? -0.012 : 0.008) + i * 0.7;
    });
    if (this.nebulaDisk) this.nebulaDisk.rotation.z = elapsed * 0.018;
  }

  dispose() {
    this.mixer?.stopAllAction();
    this.mixer?.uncacheRoot(this.model);
    this.flow.removeFromParent();
    for (const halo of this.halos) halo.removeFromParent();
    for (const sprite of this.dust) sprite.removeFromParent();
    this.nebulaDisk?.removeFromParent();
    for (const resource of this.resources) resource.dispose();
    this.resources.clear();
  }
}
