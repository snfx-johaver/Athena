import * as THREE from 'three';

export function isTreeModel(filename) {
  return ['digital_tree_3d.glb', 'tree_of_life_deep_roots.glb',
    'tree_of_life_golden_roots_textured.glb'].includes(filename);
}

export function orientThemeModel(model, filename) {
  // These supplied assets were exported Z-up; keep their animated roots Y-up.
  if (isTreeModel(filename)) {
    for (const child of model.children) child.rotation.x -= Math.PI / 2;
  }
  model.updateMatrixWorld(true);
  return model;
}

export function applyThemeTexture(model, texture, filename, options = {}) {
  if (model.getObjectByName('Central_Galactic_Core') && model.getObjectByName('CORE_ROTATION')) {
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.flipY = false;
    const mapped = new Map();
    let applied = 0;
    model.traverse(child => {
      if (!child.isMesh || !child.geometry.getAttribute('uv')) return;
      const previous = Array.isArray(child.material) ? child.material : [child.material];
      const materials = previous.map(material => {
        if (!mapped.has(material)) {
          const copy = material.clone();
          copy.map = texture;
          if (copy.emissive) copy.emissiveMap = texture;
          copy.needsUpdate = true;
          mapped.set(material, copy);
        }
        return mapped.get(material);
      });
      child.material = Array.isArray(child.material) ? materials : materials[0];
      applied++;
    });
    for (const material of mapped.keys()) material.dispose();
    return applied;
  }
  if (filename.split('/').pop() !== 'tree-texture.png') return applyThemeMatcap(model, texture, options);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.flipY = false;
  let applied = 0;
  model.traverse(child => {
    if (!child.isMesh || !child.geometry.getAttribute('uv') || /eye|iris|pupil/i.test(child.name || '')) return;
    const previous = Array.isArray(child.material) ? child.material : [child.material];
    const materials = previous.map(material => {
      const mapped = material.clone();
      mapped.map = texture;
      if (mapped.color) mapped.color.set(0xffffff);
      mapped.needsUpdate = true;
      return mapped;
    });
    child.material = Array.isArray(child.material) ? materials : materials[0];
    previous.forEach(material => material.dispose());
    applied++;
  });
  return applied;
}

export function applyThemeMatcap(model, texture, { canopyOnly = false } = {}) {
  texture.colorSpace = THREE.SRGBColorSpace;
  let applied = 0;
  model.traverse(child => {
    if (!child.isMesh) return;
    if (/eye|iris|pupil/i.test(child.name || '')) return;
    if (canopyOnly && child.name !== 'gaia-leaf') return;
    // Some tracked unlit GLBs omit normals; matcaps otherwise render as silhouettes.
    if (!child.geometry.getAttribute('normal')) child.geometry.computeVertexNormals();
    const previous = Array.isArray(child.material) ? child.material : [child.material];
    child.material = new THREE.MeshMatcapMaterial({
      matcap: texture, side: THREE.DoubleSide, flatShading: false,
      transparent: canopyOnly, opacity: canopyOnly ? 0.48 : 1,
      depthWrite: !canopyOnly,
    });
    previous.forEach(material => material?.dispose());
    applied++;
  });
  return applied;
}

export function fitGaiaTreeViewport(group, width = window.innerWidth, height = window.innerHeight) {
  group.position.set(width <= 768 ? 4 : 0, -3, -6);
  group.scale.setScalar(width <= 768 ? Math.min(0.78, width / height * 0.98) : 1);
}

export function attachEstimatedEyeGlow(model, center, size) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d');
  const gradient = context.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [stop, color] of [
    [0, 'rgba(130, 220, 255, 1)'], [0.1, 'rgba(100, 200, 255, 0.9)'],
    [0.3, 'rgba(80, 160, 255, 0.5)'], [0.5, 'rgba(108, 99, 255, 0.2)'],
    [0.8, 'rgba(108, 99, 255, 0.05)'], [1, 'rgba(0, 0, 0, 0)'],
  ]) gradient.addColorStop(stop, color);
  context.fillStyle = gradient;
  context.fillRect(0, 0, 128, 128);
  const texture = new THREE.CanvasTexture(canvas);
  const sprites = [];
  const lights = [];
  for (const side of [-1, 1]) {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: texture, color: 0x44ccff, blending: THREE.AdditiveBlending,
      transparent: true, opacity: 1, depthWrite: false, depthTest: false,
    }));
    sprite.name = 'estimated-eye-glow';
    sprite.position.set(side * size.x * 0.13, center.y + size.y * 0.06, center.z + size.z * 0.15);
    sprite.scale.set(size.y * 0.18, size.y * 0.18, 1);
    sprite.renderOrder = 999;
    const light = new THREE.PointLight(0x44ccff, 2, size.y * 0.4, 2);
    light.position.copy(sprite.position);
    model.add(sprite, light);
    sprites.push(sprite);
    lights.push(light);
  }
  return { sprites, lights };
}

export function buildProceduralGaiaTree() {
  const group = new THREE.Group();
  group.name = 'gaia-holographic-tree';
  const facets = new THREE.MeshBasicMaterial({
    color: 0x28efa4, transparent: true, opacity: 0.2,
    side: THREE.DoubleSide, depthWrite: false,
  });
  const wire = new THREE.LineBasicMaterial({
    color: 0xc7ffe9, transparent: true, opacity: 0.28,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const glow = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const radius = Math.hypot((x - 7.5) / 7.5, (y - 7.5) / 7.5);
      const index = (y * 16 + x) * 4;
      glow.set([255, 255, 255, Math.round(Math.max(0, 1 - radius) ** 2 * 255)], index);
    }
  }
  const nodeTexture = new THREE.DataTexture(glow, 16, 16);
  nodeTexture.needsUpdate = true;
  const nodes = new THREE.PointsMaterial({
    color: 0xffffff, size: 0.55, map: nodeTexture, transparent: true, opacity: 1,
    blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, toneMapped: false,
  });
  function lattice(geometry, name, material) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    const lines = new THREE.LineSegments(new THREE.WireframeGeometry(geometry), wire);
    lines.name = `${name}-edges`;
    group.add(mesh, lines);
    // One point per geometric vertex, not one per incident triangle.
    const unique = new Map();
    const position = geometry.getAttribute('position');
    for (let index = 0; index < position.count; index++) {
      const point = [position.getX(index), position.getY(index), position.getZ(index)];
      unique.set(point.map(value => value.toFixed(3)).join(','), point);
    }
    const points = new THREE.BufferGeometry();
    points.setAttribute('position', new THREE.Float32BufferAttribute([...unique.values()].flat(), 3));
    const lights = new THREE.Points(points, nodes);
    lights.name = `${name}-nodes`;
    lights.renderOrder = 2;
    group.add(lights);
  }
  function branch(points, radius, tipRadius) {
    const curve = new THREE.CatmullRomCurve3(points.map(point => new THREE.Vector3(...point)));
    const segments = 7;
    const sides = 5;
    const geometry = new THREE.TubeGeometry(curve, segments, radius, sides, false);
    const position = geometry.getAttribute('position');
    for (let ring = 0; ring <= segments; ring++) {
      const center = curve.getPointAt(ring / segments);
      const taper = THREE.MathUtils.lerp(1, tipRadius / radius, ring / segments);
      for (let side = 0; side <= sides; side++) {
        const index = ring * (sides + 1) + side;
        position.setXYZ(index,
          center.x + (position.getX(index) - center.x) * taper,
          center.y + (position.getY(index) - center.y) * taper,
          center.z + (position.getZ(index) - center.z) * taper);
      }
    }
    geometry.computeVertexNormals();
    lattice(geometry, 'gaia-branch', facets);
  }
  branch([[0, -17, 0], [1.5, -10, 0], [-1.8, -1, 0.6], [0, 8, 0]], 1.6, 0.55);
  [
    [[-1, 1, 0], [-6, 7, -1], [-11, 12, -1], [-17, 16, -1]],
    [[0, 5, 0], [5, 9, 0], [10, 12, 1], [16, 15, 1]],
    [[0, 7, 0], [-2, 13, 2], [-6, 18, 4], [-9, 21, 4]],
    [[0, 8, 0], [3, 13, -1], [8, 18, -3], [12, 21, -3]],
  ].forEach(points => branch(points, 0.7, 0.12));
  for (let root = 0; root < 5; root++) {
    const angle = root * Math.PI * 2 / 5;
    branch([[0, -14, 0], [Math.cos(angle) * 1.8, -16.4, Math.sin(angle) * 1.8],
      [Math.cos(angle) * 4, -17, Math.sin(angle) * 4]], 0.5, 0.08);
  }
  const canopy = new THREE.IcosahedronGeometry(1, 3);
  const positions = canopy.getAttribute('position');
  for (let index = 0; index < positions.count; index++) {
    const x = positions.getX(index);
    const y = positions.getY(index);
    const z = positions.getZ(index);
    const ridge = 1 + 0.13 * Math.sin(x * 9 + z * 4) * Math.cos(y * 5);
    positions.setXYZ(index,
      x * 21 * ridge + y * 2,
      19 + y * 7.8 * ridge + Math.sin(x * 3) * 2,
      z * 10 * ridge);
  }
  canopy.computeVertexNormals();
  lattice(canopy, 'gaia-leaf', facets.clone());
  const baseMaterial = new THREE.MeshBasicMaterial({
    color: 0x61ffce, transparent: true, opacity: 0.16,
    side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const base = new THREE.Mesh(new THREE.CircleGeometry(11, 96), baseMaterial);
  base.name = 'gaia-base-glow';
  base.rotation.x = -Math.PI / 2;
  base.position.y = -17.2;
  group.add(base);
  for (const [radius, width, opacity] of [[10.8, 0.22, 0.9], [13.4, 0.06, 0.5], [17, 0.05, 0.3], [21, 0.04, 0.15]]) {
    const material = baseMaterial.clone();
    material.opacity = opacity;
    const ring = new THREE.Mesh(new THREE.RingGeometry(radius, radius + width, 128), material);
    ring.name = 'gaia-base-ring';
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -17;
    group.add(ring);
  }
  fitGaiaTreeViewport(group);
  return group;
}
