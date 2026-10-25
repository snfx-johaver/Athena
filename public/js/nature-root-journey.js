import * as THREE from 'three';

const isCanopyBranch = name => /^(?:Primary_.*_Branch_|Natural_Branch_)/.test(name);

export function usesNatureRootJourney(themeId, filename) {
  return themeId === 'gaia' && filename === 'tree.glb';
}

export function natureParticleOpacity(phase) {
  const smooth = value => {
    const t = Math.max(0, Math.min(1, value));
    return t * t * (3 - 2 * t);
  };
  return smooth(phase / 0.08) * smooth((1 - phase) / 0.12);
}

export function naturePathIndex(particleIndex, cycle, particleCount, pathCount) {
  return (particleIndex + cycle * particleCount) % pathCount;
}

export function descendNaturePoints(points) {
  for (let i = 1; i < points.length; i++) {
    points[i].y = Math.min(points[i].y, points[i - 1].y);
  }
  return points;
}

// Follow the camera-facing surface of each exported tube, in model coordinates.
function surfacePath(mesh, inverse) {
  const positions = mesh.geometry.getAttribute('position');
  const transform = new THREE.Matrix4().multiplyMatrices(inverse, mesh.matrixWorld);
  const vertices = [];
  const point = new THREE.Vector3();
  for (let i = 0; i < positions.count; i++) {
    vertices.push(point.fromBufferAttribute(positions, i).applyMatrix4(transform).clone());
  }
  const min = Math.min(...vertices.map(vertex => vertex.y));
  const max = Math.max(...vertices.map(vertex => vertex.y));
  const bins = Array.from({ length: 24 }, () => []);
  for (const vertex of vertices) {
    const index = Math.min(23, Math.floor((max - vertex.y) / (max - min || 1) * 24));
    bins[index].push(vertex);
  }
  return bins.filter(bin => bin.length).map(bin => {
    const front = bin.reduce((a, b) => a.z > b.z ? a : b).clone();
    front.z += 0.04;
    return front;
  });
}

export function sampleNaturePaths(model) {
  model.updateMatrixWorld(true);
  const inverse = model.matrixWorld.clone().invert();
  const branches = [], roots = [];
  let trunk;
  model.traverse(mesh => {
    if (!mesh.isMesh) return;
    if (isCanopyBranch(mesh.name)) branches.push(surfacePath(mesh, inverse));
    else if (/^Deep_Primary_Root_/.test(mesh.name)) roots.push(surfacePath(mesh, inverse));
    else if (mesh.name === 'Main_Textured_Trunk') trunk = surfacePath(mesh, inverse);
  });
  if (!trunk || !branches.length || !roots.length) {
    throw new Error('Nature journey requires the supplied tree branch, trunk and primary-root geometry');
  }
  const canopyTop = Math.max(...branches.map(branch => branch[0].y));
  const canopyBottom = Math.min(...branches.map(branch => branch.at(-1).y));
  const tips = branches.filter(branch => branch[0].y > canopyBottom + (canopyTop - canopyBottom) * 0.75)
    .sort((a, b) => Math.atan2(a[0].z, a[0].x) - Math.atan2(b[0].z, b[0].x));
  if (!tips.length) throw new Error('Nature journey cannot find the supplied tree canopy tips');
  return tips.map((branch, i) => {
    const root = roots[Math.floor(i * roots.length / tips.length)];
    const points = [...branch];
    const visited = new Set([branch]);
    for (let depth = 0; depth < 32; depth++) {
      const end = points.at(-1);
      const next = branches.filter(candidate => !visited.has(candidate)
        && candidate[0].y < points[0].y && candidate.at(-1).y < end.y - 0.2)
        .sort((a, b) => a[0].distanceTo(end) - b[0].distanceTo(end))[0];
      if (!next || next[0].distanceTo(end) > 1.5) break;
      points.push(...next);
      visited.add(next);
    }
    points.push(...trunk.filter(point => point.y < points.at(-1).y));
    points.push(...root.filter(point => point.y < points.at(-1).y));
    return new THREE.CatmullRomCurve3(points, false, 'centripetal');
  });
}

export class NatureRootJourney {
  constructor(model, { mobile = false, reducedMotion = false } = {}) {
    this.model = model;
    this.reducedMotion = reducedMotion;
    this.paths = sampleNaturePaths(model).map(curve => descendNaturePoints(curve.getSpacedPoints(255)));
    this.baseRotationY = model.rotation.y;
    this.bounds = new THREE.Box3().setFromObject(model);
    // Undo the generic avatar fit before composing the canopy rather than the whole tree.
    const inverse = model.matrixWorld.clone().invert();
    this.bounds.applyMatrix4(inverse);
    const canopy = new THREE.Box3();
    model.traverse(mesh => {
      if (!mesh.isMesh || !isCanopyBranch(mesh.name)) return;
      mesh.geometry.computeBoundingBox();
      canopy.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld).applyMatrix4(inverse));
    });
    this.canopyCenter = canopy.getCenter(new THREE.Vector3());
    this.canopyY = this.canopyCenter.y;
    this.rootY = Math.min(...this.paths.map(path => path.at(-1).y));
    this.count = mobile ? 160 : 384;
    this.positions = new Float32Array(this.count * 3);
    this.alphas = new Float32Array(this.count);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage));
    this.material = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, depthTest: false,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        attribute float aAlpha;
        varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * viewPosition;
          gl_PointSize = clamp(420.0 / max(1.0, -viewPosition.z), 3.0, 12.0);
        }`,
      fragmentShader: `
        varying float vAlpha;
        void main() {
          float radius = length(gl_PointCoord - 0.5) * 2.0;
          if (radius > 1.0) discard;
          float glow = pow(1.0 - radius, 1.5);
          gl_FragColor = vec4(mix(vec3(0.08, 1.0, 0.2), vec3(0.8, 1.0, 0.65),
            pow(1.0 - radius, 5.0)), glow * vAlpha);
        }`,
    });
    this.points = new THREE.Points(geometry, this.material);
    this.points.name = 'gaia-root-flow';
    this.points.frustumCulled = false;
    model.add(this.points);
    this.glowUniform = { value: 0.012 };
    this.glowBindings = new Map();
    this.glowMeshes = [];
    model.traverse(mesh => {
      if (mesh.isMesh && (isCanopyBranch(mesh.name) || /Trunk|Root_/.test(mesh.name))) {
        this.glowMeshes.push(mesh);
      }
    });
    this.update(0);
  }

  resize(camera, width, height) {
    this.distance = 52;
    const visibleHeight = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * this.distance;
    const visibleWidth = visibleHeight * width / height;
    this.scale = Math.min(3.6, visibleWidth * 0.78 / (this.bounds.max.x - this.bounds.min.x));
    this.model.scale.setScalar(this.scale);
    this.model.position.set(-this.canopyCenter.x * this.scale, -this.canopyY * this.scale, 0);
    this.model.parent.position.set(0, 0, 0);
    this.model.parent.rotation.set(0, 0, 0);
  }

  follow(camera, progress) {
    const t = Math.max(0, Math.min(1, progress));
    const y = (this.rootY - this.canopyY) * this.scale * t;
    this.model.rotation.y = this.baseRotationY + t * 0.28;
    camera.position.set(0, y, this.distance);
    camera.lookAt(0, y, 0);
  }

  update(time) {
    const elapsed = this.reducedMotion ? 0 : time;
    this.glowUniform.value = 0.012 + Math.sin(elapsed * 0.7) * 0.002;
    for (const mesh of this.glowMeshes) {
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (this.glowBindings.has(material)) continue;
        const compile = material.onBeforeCompile;
        const cacheKey = material.customProgramCacheKey;
        this.glowBindings.set(material, { compile, cacheKey });
        material.onBeforeCompile = (shader, renderer) => {
          compile.call(material, shader, renderer);
          shader.uniforms.uNatureGlow = this.glowUniform;
          shader.fragmentShader = 'uniform float uNatureGlow;\n' + shader.fragmentShader;
          shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>',
            'outgoingLight += vec3(0.12, 1.0, 0.24) * uNatureGlow;\n#include <opaque_fragment>');
        };
        material.customProgramCacheKey = () => cacheKey.call(material) + ':nature-soft-glow';
        material.needsUpdate = true;
      }
    }
    const point = new THREE.Vector3();
    for (let i = 0; i < this.count; i++) {
      const cycleProgress = i / this.count + elapsed / (18 + i % 7);
      const cycle = Math.floor(cycleProgress);
      const phase = cycleProgress - cycle;
      const pathIndex = naturePathIndex(i, cycle, this.count, this.paths.length);
      const path = this.paths[pathIndex];
      const index = phase * (path.length - 1);
      const low = Math.floor(index);
      point.copy(path[low]).lerp(path[Math.min(low + 1, path.length - 1)], index - low);
      point.toArray(this.positions, i * 3);
      this.alphas[i] = natureParticleOpacity(phase);
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.aAlpha.needsUpdate = true;
  }

  dispose() {
    for (const [material, { compile, cacheKey }] of this.glowBindings) {
      material.onBeforeCompile = compile;
      material.customProgramCacheKey = cacheKey;
      material.needsUpdate = true;
    }
    this.glowBindings.clear();
    this.points.removeFromParent();
    this.points.geometry.dispose();
    this.material.dispose();
  }
}
