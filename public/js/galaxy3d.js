/**
 * The Kometa Galaxy in three dimensions.
 *
 * WHY WebGL AND NOT CSS 3D OR CANVAS
 *
 * The flat galaxy was SVG, which was the right choice for a few hundred dots.
 * This draws one textured quad per TITLE, and a library with a few thousand
 * films means a few thousand textured quads that must rotate, zoom and be
 * picked. CSS 3D transforms would make each one a composited DOM layer and the
 * browser would run out of memory long before the library does. 2D canvas has
 * no depth buffer, so every frame would need a manual painter's-algorithm sort
 * of every quad. WebGL sorts in hardware and draws these in a handful of calls.
 *
 * The weight argument is the honest part: Three.js is roughly 600 KB of
 * JavaScript and this page already ships a lot. It costs NOTHING NEW here,
 * because index.html already loads three@0.170.0 through its importmap for
 * public/js/scene.js and already preloads it. This module imports the same
 * specifier and so shares that one copy. If the homepage scene were ever
 * removed, this becomes a real 600 KB decision on a page behind auth, and that
 * is the tradeoff to revisit -- not a reason to hand-roll a renderer now.
 *
 * WHAT IS MEASURED AND WHAT IS DECORATION
 *
 * Measured, and therefore load-bearing:
 *   - how many objects a collection has: one per title Plex reports
 *   - which poster is on which object
 *
 * Decoration, and deliberately arbitrary:
 *   - where a cluster sits in space. Position is a deterministic hash of the
 *     collection name so the sky is stable between reloads. It is NOT a
 *     similarity map and no meaning should be read into two clusters being
 *     near each other.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// Posters are far heavier than dots. Above this many titles the renderer stops
// requesting artwork and draws untextured panels instead. The number is
// REPORTED on the page rather than applied silently -- a galaxy that quietly
// dropped art would look identical to one whose art failed to load.
//
// UNMEASURED -- this is not a measured cliff. It was reasoned about, never
// profiled against a real library, so treat it as a placeholder rather than a
// tuned value. What makes it safe to ship at a guessed number is that it is
// reported: if it is wrong, the page says so instead of hiding it.
const POSTER_BUDGET = 1200;

// Concurrent poster requests. Without a cap, a 900-title collection opens 900
// sockets at once and the browser queues them all anyway, but the page becomes
// unresponsive while it happens.
//
// This is the ONLY concurrency ceiling on poster fetching anywhere in the stack.
// lib/plex.js deliberately has none -- see the concurrency note there. Raising
// this number raises the load on the Plex server directly, with nothing on the
// server side to catch it.
const POSTER_CONCURRENCY = 6;

const CAMERA_TWEEN_MS = 1100;
const FOCUS_FADE = 0.18;
const FOCUS_SCALE = 1.22;

// One shared geometry and one shared "no artwork" material for every panel.
// Per-object geometry is what turns a few thousand quads into a memory problem.
const PANEL = new THREE.PlaneGeometry(1, 1.5);

/**
 * The "no artwork" material.
 *
 * This is the single most important visual decision in the file. A missing
 * poster must look MISSING. The obvious implementation -- a grey film-reel
 * placeholder -- is exactly wrong: at a glance, and certainly in a screenshot,
 * it is indistinguishable from real cover art, and it converts "Plex has no
 * image for this title" into "this is what this title looks like".
 *
 * So an artless title gets a hollow, unfilled frame: transparent centre,
 * visible edge, obviously not a picture of anything. It reads as a gap in the
 * shelf, which is what it is.
 */
function makeMissingMaterial() {
  return new THREE.MeshBasicMaterial({
    color: 0x6c63ff,
    wireframe: true,
    transparent: true,
    opacity: 0.35,
  });
}

// Deterministic hash, matching the flat renderer's intent: the same name always
// lands in the same place, so the sky does not reshuffle on every reload.
function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Cluster centres on a Fibonacci sphere.
 *
 * Even distribution with no clumping artefacts, and it is a function of index
 * and total only -- no randomness, so the layout is reproducible.
 */
function clusterCentre(index, total, radius) {
  const golden = Math.PI * (3 - Math.sqrt(5));
  const y = total === 1 ? 0 : 1 - (index / (total - 1)) * 2;
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const theta = golden * index;
  return new THREE.Vector3(Math.cos(theta) * r, y, Math.sin(theta) * r)
    .multiplyScalar(radius);
}

/**
 * Where one title sits inside its cluster.
 *
 * The cluster's RADIUS grows with the cube root of how many titles it holds, so
 * volume grows linearly with count and a big collection occupies proportionally
 * more space rather than becoming an impenetrable ball. This is the three-
 * dimensional form of the same rule the flat galaxy now uses for size.
 */
function titleOffset(seed, i, count) {
  const h = hash(seed + '#' + i);
  const radius = 1.4 * Math.cbrt(Math.max(1, count));
  const golden = Math.PI * (3 - Math.sqrt(5));
  const y = count === 1 ? 0 : 1 - (i / (count - 1)) * 2;
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const theta = golden * i;
  // A small deterministic jitter so a cluster looks like a swarm rather than a
  // lattice. It carries no meaning.
  const jitter = ((h % 1000) / 1000 - 0.5) * 0.35;
  return new THREE.Vector3(
    Math.cos(theta) * r * (1 + jitter),
    y * (1 + jitter),
    Math.sin(theta) * r * (1 + jitter),
  ).multiplyScalar(radius);
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

class PosterLoader {
  constructor(concurrency) {
    this.queue = [];
    this.active = 0;
    this.concurrency = concurrency;
    this.cache = new Map();
    this.stopped = false;
    this.loaded = 0;
    this.failed = 0;
  }

  request(thumbPath, onTexture) {
    if (this.stopped || !thumbPath) return;
    if (this.cache.has(thumbPath)) {
      onTexture(this.cache.get(thumbPath));
      return;
    }
    this.queue.push({ thumbPath, onTexture });
    this.pump();
  }

  pump() {
    while (!this.stopped && this.active < this.concurrency && this.queue.length) {
      const job = this.queue.shift();
      this.active++;
      const loader = new THREE.TextureLoader();
      loader.load(
        '/api/kometa/plex/poster?path=' + encodeURIComponent(job.thumbPath),
        (texture) => {
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.generateMipmaps = true;
          texture.minFilter = THREE.LinearMipmapLinearFilter;
          this.cache.set(job.thumbPath, texture);
          this.loaded++;
          this.active--;
          if (!this.stopped) job.onTexture(texture);
          this.pump();
        },
        undefined,
        () => {
          // A poster that fails to load keeps the hollow frame. It is not
          // retried into a placeholder and it is not silently counted as
          // present: `failed` is reported to the page.
          this.failed++;
          this.active--;
          this.pump();
        },
      );
    }
  }

  dispose() {
    this.stopped = true;
    this.queue.length = 0;
    for (const texture of this.cache.values()) texture.dispose();
    this.cache.clear();
  }
}

export class Galaxy3D {
  constructor(canvas, options) {
    this.canvas = canvas;
    this.onSelect = options && typeof options.onSelect === 'function'
      ? options.onSelect
      : null;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.1, 4000);
    this.camera.position.set(0, 0, 160);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 3;
    this.controls.maxDistance = 900;

    this.missingMaterial = makeMissingMaterial();
    this.loader = new PosterLoader(POSTER_CONCURRENCY);

    // Every rendered title, by lowercased name, for the search.
    this.index = new Map();
    // Titles present in the DATA but deliberately not rendered. The search must
    // be able to tell a visitor "it is there, it is just not on screen" rather
    // than reporting no match and being wrong.
    this.unrendered = new Map();
    this.meshes = [];
    this.collectionLines = [];
    this.focusedCollection = null;
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.pointerDown = null;

    this.tween = null;
    this.home = null;
    this.running = false;
    this.disposed = false;
    this.inViewport = false;
    this.raf = null;
    this.reducedMotion = window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this._onResize = () => this.resize();
    this._onPointerDown = (event) => {
      this.pointerDown = { x: event.clientX, y: event.clientY };
    };
    this._onPointerUp = (event) => {
      if (!this.pointerDown || event.button !== 0) return;
      const moved = Math.hypot(
        event.clientX - this.pointerDown.x,
        event.clientY - this.pointerDown.y,
      );
      this.pointerDown = null;
      if (moved <= 5) this.pick(event);
    };
    window.addEventListener('resize', this._onResize);
    canvas.addEventListener('pointerdown', this._onPointerDown);
    canvas.addEventListener('pointerup', this._onPointerUp);
    this._onVisibility = () => this._syncAnimation();
    document.addEventListener('visibilitychange', this._onVisibility);
    this.visibilityObserver = new IntersectionObserver(entries => {
      this.inViewport = entries.some(entry => entry.isIntersecting);
      this._syncAnimation();
    });
    this.visibilityObserver.observe(canvas);
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Build the sky.
   *
   * `collections` is a list of groups with names and Plex title arrays. The
   * movie view normally passes one deduplicated group so the whole library is
   * one navigable galaxy rather than one disconnected sphere per Plex section.
   */
  build(collections, budget) {
    this.clear();
    const posterBudget = Number.isFinite(budget) ? budget : POSTER_BUDGET;
    const total = collections.length;
    let rendered = 0;
    let artRequested = 0;
    let artless = 0;
    let emptyInPlex = 0;

    collections.forEach((col, ci) => {
      const centre = clusterCentre(ci, total, 90 + Math.min(120, total * 1.2));
      const items = Array.isArray(col.items) ? col.items : [];
      // An empty title list has two completely different causes and they must
      // not be treated alike.
      //
      // If Plex was never asked, or could not be reached, or did not match this
      // collection, then we know nothing about its contents and the log's own
      // count is the best available size. Those panels carry no title and are
      // not indexed for search -- claiming a searchable title we never read
      // would be inventing data.
      //
      // But if Plex MATCHED this collection and answered completely and
      // returned nothing, that is a measurement: the collection is empty.
      // Measured against a real server, this is common -- the first collection
      // in section 1, "Audio Language Collections", has childCount 0. Falling
      // back to the log's count there would draw frames for titles Plex has
      // explicitly said do not exist, which is the same invention the paragraph
      // above refuses, arriving from the other direction.
      const plexAnswered = col.plexMatched === true && col.plexSearchComplete !== false;
      const count = items.length
        ? items.length
        : (plexAnswered ? 0 : (Number.isFinite(col.itemCount) ? col.itemCount : 0));
      // A collection the run log says holds titles but Plex reports as empty is
      // a disagreement between two sources, not a rendering detail. It is
      // counted so the page can say so rather than just drawing nothing.
      if (plexAnswered && !items.length &&
          Number.isFinite(col.itemCount) && col.itemCount > 0) {
        emptyInPlex++;
      }
      const group = new THREE.Group();
      group.position.copy(centre);
      group.userData.collection = col.name;

      const buckets = new Map();
      if (items.length) {
        items.forEach((item) => {
          const names = Array.isArray(item.collections)
            ? item.collections.map(name => String(name || '').trim()).filter(Boolean)
            : [];
          const primary = names[0] || '';
          if (!buckets.has(primary)) buckets.set(primary, []);
          buckets.get(primary).push(item);
        });
      } else if (count) {
        buckets.set('', Array.from({ length: count }, () => null));
      }

      const namedBuckets = [...buckets.entries()].filter(([name]) => name);
      const namedIndexes = new Map(namedBuckets.map(([name], index) => [name, index]));
      const clusterRadius = Math.max(7, 3.2 * Math.cbrt(Math.max(1, count)));
      const links = new Map();

      [...buckets.entries()].forEach(([clusterName, clusterItems], clusterIndex) => {
        const clusterPosition = clusterName
          ? clusterCentre(namedIndexes.get(clusterName), Math.max(1, namedBuckets.length), clusterRadius)
          : new THREE.Vector3();

        clusterItems.forEach((item, itemIndex) => {
          const mesh = new THREE.Mesh(PANEL, this.missingMaterial);
          const local = clusterName
            ? titleOffset(clusterName, itemIndex, clusterItems.length).multiplyScalar(0.52)
            : titleOffset(col.name, itemIndex, Math.max(1, clusterItems.length));
          mesh.position.copy(clusterPosition).add(local);
          mesh.userData.title = item ? item.title : null;
          mesh.userData.library = item && item.library ? item.library : col.name;
          mesh.userData.collections = item && Array.isArray(item.collections)
            ? item.collections.slice()
            : [];
          mesh.userData.item = item;
          mesh.userData.visualOpacity = 1;
          mesh.userData.visualScale = 1;
          mesh.onBeforeRender = (_renderer, _scene, _camera, _geometry, material) => {
            material.opacity = mesh.userData.visualOpacity;
            material.transparent = true;
            material.depthWrite = mesh.userData.visualOpacity > 0.5;
          };
          group.add(mesh);
          this.meshes.push(mesh);
          rendered++;

          if (item && item.thumb && artRequested < posterBudget) {
            artRequested++;
            this.loader.request(item.thumb, (texture) => {
              mesh.material = new THREE.MeshBasicMaterial({
                map: texture, transparent: true,
              });
            });
          } else {
            artless++;
          }

          if (item && item.title) {
            const key = item.title.toLowerCase();
            if (!this.index.has(key)) this.index.set(key, []);
            this.index.get(key).push({
              title: item.title, collection: item.library || col.name, mesh, item,
            });
            for (const name of mesh.userData.collections) {
              if (!links.has(name)) links.set(name, []);
              links.get(name).push(mesh);
            }
          }
        });
      });

      for (const [name, members] of links) {
        if (members.length < 2) continue;
        const points = [];
        const hub = members[0].position;
        for (let i = 1; i < members.length; i++) {
          points.push(hub.clone(), members[i].position.clone());
        }
        const geometry = new THREE.BufferGeometry().setFromPoints(points);
        const material = new THREE.LineBasicMaterial({
          color: 0x8d86ff,
          transparent: true,
          opacity: 0.18,
          depthWrite: false,
        });
        const line = new THREE.LineSegments(geometry, material);
        line.userData.collection = name;
        line.userData.visualOpacity = 0.18;
        group.add(line);
        this.collectionLines.push(line);
      }

      // Titles Plex reported that this build chose not to draw. Recorded so the
      // search can say so instead of reporting "no match" for something that
      // demonstrably exists.
      if (items.length > count) {
        for (let i = count; i < items.length; i++) {
          const it = items[i];
          if (it && it.title) {
            this.unrendered.set(it.title.toLowerCase(), {
              title: it.title, collection: it.library || col.name,
            });
          }
        }
      }

      this.scene.add(group);
    });

    this.resize();
    this.frameAll();
    return {
      collections: total,
      rendered,
      artRequested,
      artless,
      emptyInPlex,
      posterBudget,
      budgetApplied: artRequested >= posterBudget,
    };
  }

  frameAll() {
    const box = new THREE.Box3().setFromObject(this.scene);
    if (box.isEmpty()) return;

    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const radius = Math.max(1, sphere.radius);
    const verticalFov = THREE.MathUtils.degToRad(this.camera.fov);
    const fitHeight = radius / Math.tan(verticalFov / 2);
    const fitWidth = fitHeight / Math.max(0.25, this.camera.aspect);
    const distance = Math.max(fitHeight, fitWidth) * 1.18;
    const direction = this.camera.position.clone().sub(this.controls.target);
    if (direction.lengthSq() < 0.001) direction.set(0, 0, 1);
    direction.normalize();

    this.controls.target.copy(sphere.center);
    this.camera.position.copy(sphere.center).addScaledVector(direction, distance);
    this.camera.near = Math.max(0.1, distance / 1000);
    this.camera.far = Math.max(4000, distance + radius * 20);
    this.camera.updateProjectionMatrix();
    this.controls.minDistance = Math.max(2, radius * 0.12);
    this.controls.maxDistance = Math.max(200, radius * 25);
    this.controls.update();
    this.home = {
      position: this.camera.position.clone(),
      target: this.controls.target.clone(),
    };
  }

  resetView() {
    this.clearFocus();
    if (!this.home) {
      this.frameAll();
      return;
    }
    this.tween = null;
    this.camera.position.copy(this.home.position);
    this.controls.target.copy(this.home.target);
    this.controls.update();
  }

  zoomBy(factor) {
    const offset = this.camera.position.clone().sub(this.controls.target);
    const distance = THREE.MathUtils.clamp(
      offset.length() * factor,
      this.controls.minDistance,
      this.controls.maxDistance,
    );
    if (offset.lengthSq() < 0.001) offset.set(0, 0, 1);
    this.camera.position.copy(this.controls.target)
      .add(offset.normalize().multiplyScalar(distance));
    this.tween = null;
    this.controls.update();
  }

  rotateBy(angle) {
    const offset = this.camera.position.clone().sub(this.controls.target);
    offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), angle);
    this.camera.position.copy(this.controls.target).add(offset);
    this.tween = null;
    this.controls.update();
  }

  /**
   * Record titles that exist in the data but were never handed to build() --
   * for example because the collection list itself was truncated by the log
   * parser's cap. The search reports these as present-but-not-rendered.
   */
  noteUnrendered(title, collection) {
    if (!title) return;
    this.unrendered.set(String(title).toLowerCase(), { title, collection: collection || null });
  }

  /**
   * Find a title and fly to it.
   *
   * Returns a result the caller must present. The four outcomes are distinct
   * on purpose and none of them is silence:
   *   - found:    one match, camera is moving to it
   *   - multiple: several titles share the name; they are all returned
   *   - unrendered: the title IS in the data but is not on screen
   *   - none:     no such title
   */
  search(query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return { status: 'empty' };

    const exact = this.index.get(q);
    if (exact && exact.length === 1) {
      this.focusForMesh(exact[0].mesh);
      return { status: 'found', matches: exact.map(m => ({ title: m.title, collection: m.collection })) };
    }
    if (exact && exact.length > 1) {
      // Several titles with the same name -- a remake, or the same film in two
      // collections. The camera goes to the first and the caller is told there
      // are others, rather than picking one and pretending it was unambiguous.
      this.focusForMesh(exact[0].mesh);
      return {
        status: 'multiple',
        matches: exact.map(m => ({ title: m.title, collection: m.collection })),
      };
    }

    const partial = [];
    for (const [key, entries] of this.index) {
      if (key.includes(q)) partial.push(...entries);
      if (partial.length > 24) break;
    }
    if (partial.length === 1) {
      this.focusForMesh(partial[0].mesh);
      return { status: 'found', matches: partial.map(m => ({ title: m.title, collection: m.collection })) };
    }
    if (partial.length > 1) {
      this.focusForMesh(partial[0].mesh);
      return {
        status: 'multiple',
        matches: partial.map(m => ({ title: m.title, collection: m.collection })),
      };
    }

    // Nothing rendered matches. Before answering "no match", check whether the
    // title exists in data that simply is not on screen. Answering "not found"
    // for something the site knows about is the failure this branch prevents.
    const hidden = this.unrendered.get(q)
      || [...this.unrendered.values()].find(u => u.title.toLowerCase().includes(q));
    if (hidden) {
      return { status: 'unrendered', matches: [hidden] };
    }

    return { status: 'none', matches: [] };
  }

  /**
   * Move the camera to an object over time rather than cutting to it.
   *
   * A jump cut loses the viewer completely: the sky is a spatial structure and
   * teleporting discards every cue about where the target was relative to
   * everything else. Under prefers-reduced-motion the move is immediate, which
   * is the correct reading of that preference -- the user has asked not to be
   * moved through space, and honouring it is not a degradation.
   */
  flyTo(mesh) {
    const target = new THREE.Vector3();
    mesh.getWorldPosition(target);
    const offset = new THREE.Vector3(0, 0, 6);
    const destination = target.clone().add(offset);

    if (this.reducedMotion) {
      this.camera.position.copy(destination);
      this.controls.target.copy(target);
      this.controls.update();
      this.tween = null;
      return;
    }

    this.tween = {
      fromPos: this.camera.position.clone(),
      toPos: destination,
      fromTarget: this.controls.target.clone(),
      toTarget: target,
      start: performance.now(),
      duration: CAMERA_TWEEN_MS,
    };
  }

  focusForMesh(mesh) {
    const names = mesh && Array.isArray(mesh.userData.collections)
      ? mesh.userData.collections
      : [];
    if (!names.length) {
      this.clearFocus();
      this.flyTo(mesh);
      return;
    }
    this.focusCollection(names[0]);
  }

  focusCollection(name) {
    const collection = String(name || '').trim();
    if (!collection) {
      this.clearFocus();
      return;
    }
    const members = this.meshes.filter(mesh =>
      Array.isArray(mesh.userData.collections) &&
      mesh.userData.collections.includes(collection));
    if (!members.length) return;
    this.focusedCollection = collection;

    const box = new THREE.Box3();
    const point = new THREE.Vector3();
    for (const mesh of members) {
      mesh.getWorldPosition(point);
      box.expandByPoint(point);
    }
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const direction = this.camera.position.clone().sub(this.controls.target);
    if (direction.lengthSq() < 0.001) direction.set(0, 0, 1);
    const distance = Math.max(8, sphere.radius * 3.2);
    const destination = sphere.center.clone()
      .add(direction.normalize().multiplyScalar(distance));

    if (this.reducedMotion) {
      this.camera.position.copy(destination);
      this.controls.target.copy(sphere.center);
      this.controls.update();
      this.tween = null;
      return;
    }
    this.tween = {
      fromPos: this.camera.position.clone(),
      toPos: destination,
      fromTarget: this.controls.target.clone(),
      toTarget: sphere.center.clone(),
      start: performance.now(),
      duration: CAMERA_TWEEN_MS,
    };
  }

  clearFocus() {
    this.focusedCollection = null;
  }

  pick(event) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hit = this.raycaster.intersectObjects(this.meshes, false)[0];
    if (!hit || !hit.object || !hit.object.userData.item) return;
    this.focusForMesh(hit.object);
    if (this.onSelect) this.onSelect(hit.object.userData.item);
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true;
    this._frame = () => {
      this.raf = null;
      if (!this._canRender()) return;
      if (this.tween) {
        const t = Math.min(1, (performance.now() - this.tween.start) / this.tween.duration);
        const e = easeInOutCubic(t);
        this.camera.position.lerpVectors(this.tween.fromPos, this.tween.toPos, e);
        this.controls.target.lerpVectors(this.tween.fromTarget, this.tween.toTarget, e);
        if (t >= 1) this.tween = null;
      }
      for (const mesh of this.meshes) {
        const focused = !this.focusedCollection ||
          mesh.userData.collections.includes(this.focusedCollection);
        const opacityTarget = focused ? 1 : FOCUS_FADE;
        const scaleTarget = this.focusedCollection && focused ? FOCUS_SCALE : 1;
        mesh.userData.visualOpacity +=
          (opacityTarget - mesh.userData.visualOpacity) * 0.12;
        mesh.userData.visualScale +=
          (scaleTarget - mesh.userData.visualScale) * 0.12;
        mesh.scale.setScalar(mesh.userData.visualScale);
      }
      for (const line of this.collectionLines) {
        const opacityTarget = !this.focusedCollection
          ? 0.18
          : (line.userData.collection === this.focusedCollection ? 0.78 : 0.025);
        line.userData.visualOpacity +=
          (opacityTarget - line.userData.visualOpacity) * 0.12;
        line.material.opacity = line.userData.visualOpacity;
      }
      // Panels face the camera. Without this a quad seen edge-on disappears,
      // which reads as a missing film rather than as a flat object.
      this.scene.traverse((obj) => {
        if (obj.isMesh) obj.quaternion.copy(this.camera.quaternion);
      });
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      this._syncAnimation();
    };
    this._syncAnimation();
  }

  _canRender() {
    return this.running && this.inViewport && !document.hidden && this.canvas.isConnected;
  }

  _syncAnimation() {
    if (!this._canRender()) {
      if (this.raf !== null) cancelAnimationFrame(this.raf);
      this.raf = null;
    } else if (this.raf === null) {
      this.raf = requestAnimationFrame(this._frame);
    }
  }

  stop() {
    this.running = false;
    this._syncAnimation();
  }

  clear() {
    for (let i = this.scene.children.length - 1; i >= 0; i--) {
      const child = this.scene.children[i];
      child.traverse((obj) => {
        if (obj.isMesh && obj.material && obj.material !== this.missingMaterial) {
          obj.material.dispose();
        }
        if (obj.isLine) {
          if (obj.geometry) obj.geometry.dispose();
          if (obj.material) obj.material.dispose();
        }
      });
      this.scene.remove(child);
    }
    this.index.clear();
    this.unrendered.clear();
    this.meshes.length = 0;
    this.collectionLines.length = 0;
    this.focusedCollection = null;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.visibilityObserver.disconnect();
    document.removeEventListener('visibilitychange', this._onVisibility);
    this.clear();
    this.loader.dispose();
    this.missingMaterial.dispose();
    this.controls.dispose();
    this.renderer.dispose();
    // Galaxy owns this context. Callers must use a fresh canvas after disposal.
    this.renderer.forceContextLoss();
    window.removeEventListener('resize', this._onResize);
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    this.canvas.removeEventListener('pointerup', this._onPointerUp);
  }
}

export const GALAXY3D_POSTER_BUDGET = POSTER_BUDGET;
export const GALAXY3D_POSTER_CONCURRENCY = POSTER_CONCURRENCY;
export { clusterCentre, titleOffset, easeInOutCubic, hash };
