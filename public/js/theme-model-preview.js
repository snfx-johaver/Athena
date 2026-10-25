(function () {
  'use strict';

  let revision = 0;
  let renderer;
  let model;
  let modules;
  let previewFrame = 0;
  let previewJourney;

  async function loadAsset(loader, url, label) {
    try {
      return await loader.loadAsync(url);
    } catch (error) {
      throw new Error(`Could not load ${label} (${url}): ${error.message || error.type || String(error)}`);
    }
  }

  function dispose(object) {
    const resources = new Set();
    object?.traverse(child => {
      if (child.geometry) resources.add(child.geometry);
      for (const material of [child.material].flat().filter(Boolean)) {
        resources.add(material);
        Object.values(material).forEach(value => {
          if (value?.isTexture) resources.add(value);
        });
      }
    });
    resources.forEach(resource => resource.dispose());
  }

  function clear() {
    revision++;
    if (previewFrame) cancelAnimationFrame(previewFrame);
    previewFrame = 0;
    previewJourney?.dispose();
    previewJourney = null;
    document.getElementById('model-preview-group').style.display = 'none';
    dispose(model);
    model = null;
    renderer?.clear();
  }

  async function show(design, theme) {
    clear();
    const current = revision;
    modules ||= Promise.all([
      import('three'),
      import('three/addons/loaders/GLTFLoader.js'),
      import('./theme-model-assets.js?v=5'),
      import('./space-galaxy-journey.js?v=2'),
    ]).catch(error => {
      modules = null;
      throw error;
    });
    const [THREE, { GLTFLoader }, {
      buildProceduralGaiaTree, applyThemeTexture, attachEstimatedEyeGlow, orientThemeModel, isTreeModel,
    }, { SpaceGalaxyJourney, usesSpaceGalaxyJourney }] = await modules;
    if (current !== revision) return;
    const group = new THREE.Group();
    const procedural = !design.modelOverride && theme.assets.model.kind === 'procedural';
    const filename = design.modelOverride || theme.assets.model.path.split('/').pop();
    const loader = new GLTFLoader();
    try {
      const gltf = procedural ? null
        : await loadAsset(loader, '/models/' + encodeURIComponent(filename), 'main model');
      const main = procedural ? buildProceduralGaiaTree() : gltf.scene;
      const galaxy = usesSpaceGalaxyJourney(theme.id, filename);
      if (!procedural) orientThemeModel(main, filename);
      group.add(main);
      let texture = design.modelTextureOverride === 'none' ? '' : design.modelTextureOverride
        ? '/images/' + encodeURIComponent(design.modelTextureOverride)
        : theme.id === 'frost' ? '' : theme.assets.texture.path;
      if (theme.id === 'gaia' && design.modelTextureOverride === 'fox.webp') texture = '/images/fox-nature.webp';
      if (texture) {
        const map = await loadAsset(new THREE.TextureLoader(), texture, 'texture');
        const applied = applyThemeTexture(main, map, texture, { canopyOnly: procedural });
        if (!applied) {
          map.dispose();
          throw new Error('Texture did not apply to any model meshes');
        }
      }
      if (design.glowingEyes && !isTreeModel(filename) && filename !== 'space.glb') {
        let eyeMeshes = 0;
        main.traverse(child => {
          if (!child.isMesh || !/eye|iris|pupil/i.test(child.name || '')) return;
          eyeMeshes++;
          const materials = [child.material].flat().map(material => {
            const glowing = material.clone();
            if (glowing.emissive) {
              glowing.emissive.set(0x6c63ff);
              glowing.emissiveIntensity = 5;
            }
            return glowing;
          });
          child.material = Array.isArray(child.material) ? materials : materials[0];
        });
        if (!eyeMeshes && !procedural) {
          const box = new THREE.Box3().setFromObject(main);
          attachEstimatedEyeGlow(main, box.getCenter(new THREE.Vector3()), box.getSize(new THREE.Vector3()));
        }
      }
      const box = new THREE.Box3().setFromObject(main);
      const size = box.getSize(new THREE.Vector3());
      const scale = 1.8 / Math.max(size.x, size.y, size.z);
      main.scale.multiplyScalar(scale);
      main.position.sub(box.getCenter(new THREE.Vector3())).multiplyScalar(scale);
      const pointMaterials = new Set();
      main.traverse(child => {
        if (child.isPoints) pointMaterials.add(child.material);
      });
      pointMaterials.forEach(material => { material.size *= scale; });
      const hasSpineModel = !galaxy && design.spineModelOverride && design.spineModelOverride !== 'none';
      if (hasSpineModel) {
        const spine = (await loadAsset(loader, '/models/' + encodeURIComponent(design.spineModelOverride), 'spine model')).scene;
        orientThemeModel(spine, design.spineModelOverride);
        const spineBox = new THREE.Box3().setFromObject(spine);
        const spineSize = spineBox.getSize(new THREE.Vector3());
        const spineScale = 0.7 / Math.max(spineSize.x, spineSize.y, spineSize.z);
        spine.scale.multiplyScalar(spineScale);
        spine.position.sub(spineBox.getCenter(new THREE.Vector3())).multiplyScalar(spineScale);
        spine.position.y -= 1.25;
        group.add(spine);
      }
      if (current !== revision) {
        dispose(group);
        return;
      }
      const canvas = document.getElementById('model-preview-canvas');
      renderer ||= new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
      renderer.setSize(280, 280);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.setClearColor(theme.colors.dark.bg);
      const scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xffffff, 1.2));
      const light = new THREE.DirectionalLight(0xffffff, 2);
      light.position.set(2, 3, 4);
      scene.add(light);
      group.rotation.y = 0.25;
      scene.add(group);
      const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
      camera.position.set(0, hasSpineModel ? 0.15 : 0.45, hasSpineModel ? 4.8 : 3);
      camera.lookAt(0, hasSpineModel ? -0.3 : 0, 0);
      if (galaxy) {
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        let texture;
        main.traverse(child => { if (child.isMesh && child.material.map) texture = child.material.map; });
        previewJourney = new SpaceGalaxyJourney(main, {
          mobile: true, reducedMotion, texture, clips: gltf.animations,
        });
        previewJourney.resize(camera, 280, 280);
        previewJourney.follow(camera, 0);
        if (!reducedMotion) {
          const started = performance.now();
          const render = now => {
            if (current !== revision) return;
            previewJourney.update((now - started) / 1000);
            renderer.render(scene, camera);
            previewFrame = requestAnimationFrame(render);
          };
          previewFrame = requestAnimationFrame(render);
        }
      }
      model = group;
      document.getElementById('model-preview-group').style.display = 'block';
      renderer.render(scene, camera);
    } catch (error) {
      dispose(group);
      throw error;
    }
  }

  window.SNFXThemePreview = Object.freeze({ show, clear });
}());
