/* ============================================================================
   SYMBOLIC.QA THREE.JS 3D ENGINE (BOOT PRELOADER + 3D KNOWLEDGE GRAPH)
   Provides high-contrast monochrome WebGL rendering with graceful 2D fallback.
   ============================================================================ */

/* ============================================================================
   A. 3D MONOCHROME BOOT PRELOADER
   ============================================================================ */
const BootLoader3D = (() => {
  let renderer = null;
  let scene = null;
  let camera = null;
  let outerMesh = null;
  let innerMesh = null;
  let rafId = null;
  let dismissed = false;

  function init() {
    const canvas = document.getElementById('boot-3d-canvas');
    if (!canvas || !window.THREE) return;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(144, 144, false);

      scene = new THREE.Scene();
      camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
      camera.position.set(0, 0, 4.2);

      const outerGeo = new THREE.IcosahedronGeometry(1.35, 0);
      const outerWire = new THREE.WireframeGeometry(outerGeo);
      outerMesh = new THREE.LineSegments(
        outerWire,
        new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.72 })
      );
      scene.add(outerMesh);

      const innerGeo = new THREE.OctahedronGeometry(0.75, 0);
      const innerWire = new THREE.WireframeGeometry(innerGeo);
      innerMesh = new THREE.LineSegments(
        innerWire,
        new THREE.LineBasicMaterial({ color: 0xa3a3a3, transparent: true, opacity: 0.55 })
      );
      scene.add(innerMesh);

      const animate = () => {
        if (dismissed || !renderer) return;
        rafId = requestAnimationFrame(animate);
        outerMesh.rotation.y += 0.018;
        outerMesh.rotation.x += 0.009;
        innerMesh.rotation.y -= 0.025;
        innerMesh.rotation.z += 0.014;
        renderer.render(scene, camera);
      };
      animate();
    } catch (_) {
      // Canvas fallback keeps the static Σ badge visible if WebGL is unavailable.
    }
  }

  function setProgress(pct, statusText) {
    const bar = document.getElementById('boot-progress');
    const status = document.getElementById('boot-status');
    if (bar && typeof pct === 'number') bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    if (status && statusText) status.textContent = statusText;
  }

  function hide() {
    if (dismissed) return;
    dismissed = true;
    setProgress(100, 'Symbolic Engine Ready');
    const overlay = document.getElementById('boot-loader');
    if (overlay) {
      setTimeout(() => {
        overlay.classList.add('boot-hidden');
        if (rafId) cancelAnimationFrame(rafId);
        if (renderer) {
          renderer.dispose();
          renderer = null;
        }
      }, 220);
    }
  }

  return { init, setProgress, hide };
})();

/* ============================================================================
   B. INTERACTIVE 3D KNOWLEDGE GRAPH (THREE.JS WEBGL)
   ============================================================================ */
const Graph3D = (() => {
  let initialized = false;
  let supported = null;
  let renderer = null;
  let scene = null;
  let camera = null;
  let rootGroup = null;
  let edgeGroup = null;
  let nodeGroup = null;
  let particleGroup = null;
  let ambientField = null;
  let rafId = null;

  let simRunning = false;
  let simTicks = 0;

  // Spherical orbit camera state
  const camState = {
    radius: 360,
    theta: 0.55,
    phi: 1.18,
    target: null,
    goalRadius: null,
    goalTarget: null,
    autoSpin: true,
    dragging: false,
    panning: false,
    moved: false,
    lastX: 0,
    lastY: 0
  };

  let nodeVisuals = new Map(); // id -> { mesh, halo, haloMat, cage, mat, radius, labelEl, spawnAt, currentScale }
  let edgeVisuals = [];        // { id, source, target, predicate, curve, lineMesh, ..., particleMeshes }
  let raycaster = null;
  let pointerNdc = null;
  let hoverNodeId = null;

  function isSupported() {
    if (supported !== null) return supported;
    if (!window.THREE) {
      supported = false;
      return false;
    }
    try {
      const testCanvas = document.createElement('canvas');
      const gl = testCanvas.getContext('webgl') || testCanvas.getContext('experimental-webgl');
      supported = Boolean(gl);
    } catch (_) {
      supported = false;
    }
    return supported;
  }

  function getContainerSize() {
    const box = document.getElementById('kg-3d-container');
    const rect = box ? box.getBoundingClientRect() : null;
    return {
      w: (rect && rect.width > 20) ? rect.width : 660,
      h: (rect && rect.height > 20) ? rect.height : 440
    };
  }

  function initScene() {
    if (initialized || !isSupported()) return false;
    const canvas = document.getElementById('kg-3d-canvas');
    const container = document.getElementById('kg-3d-container');
    if (!canvas || !container) return false;

    const { w, h } = getContainerSize();
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(46, w / h, 1, 3000);
    camState.target = new THREE.Vector3(0, 0, 0);
    raycaster = new THREE.Raycaster();
    pointerNdc = new THREE.Vector2(-99, -99);

    // Monochrome studio lighting
    scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.9);
    keyLight.position.set(160, 240, 180);
    scene.add(keyLight);
    const rimLight = new THREE.PointLight(0xd4d4d4, 0.65, 900);
    rimLight.position.set(-180, -120, -160);
    scene.add(rimLight);

    // Subtle spatial dot lattice for 3D depth reference
    const starCount = 160;
    const starPositions = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const r = 240 + (i % 7) * 28;
      const a = i * 2.39996;
      const y = ((i / starCount) - 0.5) * 320;
      starPositions[i * 3] = Math.cos(a) * r;
      starPositions[i * 3 + 1] = y;
      starPositions[i * 3 + 2] = Math.sin(a) * r;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    ambientField = new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({ color: 0x525252, size: 1.8, transparent: true, opacity: 0.45 })
    );
    scene.add(ambientField);

    rootGroup = new THREE.Group();
    edgeGroup = new THREE.Group();
    nodeGroup = new THREE.Group();
    particleGroup = new THREE.Group();
    rootGroup.add(edgeGroup);
    rootGroup.add(nodeGroup);
    rootGroup.add(particleGroup);
    scene.add(rootGroup);

    attachPointerEvents(container);
    window.addEventListener('resize', resize);

    initialized = true;
    startRenderLoop();
    return true;
  }

  function attachPointerEvents(container) {
    container.addEventListener('contextmenu', e => e.preventDefault());

    container.addEventListener('pointerdown', e => {
      camState.moved = false;
      camState.lastX = e.clientX;
      camState.lastY = e.clientY;
      camState.goalRadius = null;
      camState.goalTarget = null;
      if (e.button === 2 || e.shiftKey) {
        camState.panning = true;
      } else {
        camState.dragging = true;
      }
      G.userInteracted = true;
    });

    window.addEventListener('pointermove', e => {
      if (G.mode !== '3d' || !initialized) return;

      const rect = container.getBoundingClientRect();
      if (
        e.clientX >= rect.left && e.clientX <= rect.right &&
        e.clientY >= rect.top && e.clientY <= rect.bottom
      ) {
        pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      } else {
        pointerNdc.set(-99, -99);
      }

      const dx = e.clientX - camState.lastX;
      const dy = e.clientY - camState.lastY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) camState.moved = true;

      if (camState.dragging) {
        camState.theta -= dx * 0.007;
        camState.phi = Math.max(0.14, Math.min(Math.PI - 0.14, camState.phi - dy * 0.007));
      } else if (camState.panning && camState.target) {
        const panSpeed = camState.radius * 0.0014;
        const right = new THREE.Vector3();
        const up = new THREE.Vector3();
        camera.matrixWorld.extractBasis(right, up, new THREE.Vector3());
        camState.target.addScaledVector(right, -dx * panSpeed);
        camState.target.addScaledVector(up, dy * panSpeed);
      }

      camState.lastX = e.clientX;
      camState.lastY = e.clientY;
    });

    window.addEventListener('pointerup', () => {
      camState.dragging = false;
      camState.panning = false;
    });

    container.addEventListener('click', () => {
      if (G.mode !== '3d' || camState.moved) return;
      const hitId = pickNodeAtPointer();
      if (hitId) {
        openNodeInspector(hitId);
      } else {
        closeNodeInspector();
      }
    });

    container.addEventListener('wheel', e => {
      if (G.mode !== '3d') return;
      e.preventDefault();
      zoom(e.deltaY < 0 ? 0.88 : 1.14);
    }, { passive: false });
  }

  function updateCameraPosition() {
    if (!camera || !camState.target) return;
    const sinPhi = Math.sin(camState.phi);
    camera.position.set(
      camState.target.x + camState.radius * sinPhi * Math.sin(camState.theta),
      camState.target.y + camState.radius * Math.cos(camState.phi),
      camState.target.z + camState.radius * sinPhi * Math.cos(camState.theta)
    );
    camera.lookAt(camState.target);
  }

  function pickNodeAtPointer() {
    if (!raycaster || !pointerNdc || !camera) return null;
    if (pointerNdc.x < -1 || pointerNdc.x > 1) return null;
    raycaster.setFromCamera(pointerNdc, camera);
    const meshes = Array.from(nodeVisuals.values()).map(v => v.mesh);
    const hits = raycaster.intersectObjects(meshes, false);
    if (hits.length > 0) {
      return hits[0].object.userData.nodeId || null;
    }
    return null;
  }

  function disposeGroup(group) {
    if (!group) return;
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      if (child.geometry) child.geometry.dispose();
      if (child.material) {
        if (Array.isArray(child.material)) child.material.forEach(m => m.dispose());
        else child.material.dispose();
      }
    }
  }

  function layoutNodes3D(layoutType) {
    const nCount = G.nodes.length;
    if (!nCount) return;

    if (layoutType === 'circular') {
      // Connected 3D orbital sphere / ring distribution
      const adj = {};
      G.edges.forEach(e => {
        (adj[e.source] = adj[e.source] || []).push(e.target);
        (adj[e.target] = adj[e.target] || []).push(e.source);
      });
      const ordered = [];
      const seen = new Set();
      const seeds = [...G.nodes].sort((a, b) => (b.isRoot - a.isRoot) || (b.degree - a.degree));
      for (const seed of seeds) {
        if (seen.has(seed.id)) continue;
        const q = [seed.id];
        seen.add(seed.id);
        while (q.length) {
          const cur = q.shift();
          ordered.push(cur);
          (adj[cur] || []).forEach(nxt => {
            if (!seen.has(nxt)) {
              seen.add(nxt);
              q.push(nxt);
            }
          });
        }
      }
      const r = Math.max(95, nCount * 6.5);
      ordered.forEach((id, i) => {
        const n = G.nodeMap[id];
        if (!n) return;
        const angle = (2 * Math.PI * i) / Math.max(1, ordered.length);
        n.x3 = r * Math.cos(angle);
        n.z3 = r * Math.sin(angle);
        n.y3 = Math.sin(angle * 2) * 32;
      });
    } else if (layoutType === 'hierarchical') {
      const outMap = {};
      const inDeg = {};
      G.nodes.forEach(n => {
        outMap[n.id] = [];
        inDeg[n.id] = 0;
      });
      G.edges.forEach(e => {
        if (outMap[e.source] && inDeg[e.target] !== undefined) {
          outMap[e.source].push(e.target);
          inDeg[e.target]++;
        }
      });

      const depth = {};
      G.nodes.forEach(n => { depth[n.id] = 0; });
      const remaining = new Set(G.nodes.map(n => n.id));
      const q = G.nodes.filter(n => inDeg[n.id] === 0).map(n => n.id);
      while (remaining.size > 0) {
        if (!q.length) {
          q.push(Array.from(remaining).sort((a, b) => inDeg[a] - inDeg[b])[0]);
        }
        const cur = q.shift();
        if (!remaining.has(cur)) continue;
        remaining.delete(cur);
        (outMap[cur] || []).forEach(nxt => {
          if (remaining.has(nxt)) {
            depth[nxt] = Math.max(depth[nxt], depth[cur] + 1);
            inDeg[nxt]--;
            if (inDeg[nxt] <= 0) q.push(nxt);
          }
        });
      }

      const layers = {};
      G.nodes.forEach(n => {
        const d = depth[n.id] || 0;
        (layers[d] = layers[d] || []).push(n.id);
      });
      const keys = Object.keys(layers).map(Number).sort((a, b) => a - b);
      const maxD = Math.max(1, keys.length - 1);
      const totalH = Math.max(140, maxD * 68);

      keys.forEach((d, li) => {
        const row = layers[d];
        const y = totalH / 2 - (li / Math.max(1, maxD)) * totalH;
        if (row.length === 1) {
          const n = G.nodeMap[row[0]];
          if (n) { n.x3 = 0; n.y3 = y; n.z3 = 0; }
        } else {
          const ringR = Math.max(55, row.length * 24);
          row.forEach((id, idx) => {
            const n = G.nodeMap[id];
            if (!n) return;
            const ang = (2 * Math.PI * idx) / row.length + li * 0.35;
            n.x3 = ringR * Math.cos(ang);
            n.y3 = y;
            n.z3 = ringR * Math.sin(ang);
          });
        }
      });
    } else {
      // Seed 3D positions on a golden-angle sphere before force relaxation
      const radius = 110;
      G.nodes.forEach((n, i) => {
        const t = (i + 0.5) / Math.max(1, nCount);
        const phi = Math.acos(1 - 2 * t);
        const theta = Math.PI * (1 + Math.sqrt(5)) * i;
        n.x3 = radius * Math.sin(phi) * Math.cos(theta);
        n.y3 = radius * Math.cos(phi);
        n.z3 = radius * Math.sin(phi) * Math.sin(theta);
        n.vx3 = 0;
        n.vy3 = 0;
        n.vz3 = 0;
      });
      simRunning = true;
      simTicks = 0;
    }
  }

  function stepForce3D() {
    if (!simRunning || !G.nodes.length) return;
    simTicks++;

    const count = G.nodes.length;
    const repK = count > 14 ? 7200 : 5800;
    const idealLen = count > 14 ? 95 : 85;

    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        const a = G.nodes[i], b = G.nodes[j];
        const dx = b.x3 - a.x3;
        const dy = b.y3 - a.y3;
        const dz = b.z3 - a.z3;
        const dist = Math.max(18, Math.hypot(dx, dy, dz));
        const f = repK / (dist * dist);
        const fx = (dx / dist) * f;
        const fy = (dy / dist) * f;
        const fz = (dz / dist) * f;
        a.vx3 -= fx; a.vy3 -= fy; a.vz3 -= fz;
        b.vx3 += fx; b.vy3 += fy; b.vz3 += fz;
      }
    }

    for (const e of G.edges) {
      const a = G.nodeMap[e.source], b = G.nodeMap[e.target];
      if (!a || !b) continue;
      const dx = b.x3 - a.x3;
      const dy = b.y3 - a.y3;
      const dz = b.z3 - a.z3;
      const dist = Math.hypot(dx, dy, dz) || 1;
      const f = (dist - idealLen) * 0.045;
      const fx = (dx / dist) * f;
      const fy = (dy / dist) * f;
      const fz = (dz / dist) * f;
      a.vx3 += fx; a.vy3 += fy; a.vz3 += fz;
      b.vx3 -= fx; b.vy3 -= fy; b.vz3 -= fz;
    }

    for (const n of G.nodes) {
      n.vx3 = (n.vx3 - n.x3 * 0.015) * 0.82;
      n.vy3 = (n.vy3 - n.y3 * 0.015) * 0.82;
      n.vz3 = (n.vz3 - n.z3 * 0.015) * 0.82;
      n.x3 += n.vx3;
      n.y3 += n.vy3;
      n.z3 += n.vz3;
    }

    updateMeshPositions();

    if (simTicks >= 110) {
      simRunning = false;
      if (!G.userInteracted) fitToView(false);
    }
  }

  function rebuildSceneObjects() {
    if (!initialized) return;

    disposeGroup(nodeGroup);
    disposeGroup(edgeGroup);
    disposeGroup(particleGroup);
    nodeVisuals.clear();
    edgeVisuals = [];

    const labelsLayer = document.getElementById('kg-3d-labels');
    if (labelsLayer) labelsLayer.innerHTML = '';

    // Create 3D nodes + projected label elements with staggered spawn animation
    const nowMs = performance.now();
    G.nodes.forEach((n, idx) => {
      const r = Math.min(7.2, Math.max(n.isRoot ? 5.8 : 4.4, 4 + Math.floor(n.degree * 0.45)));
      const geo = new THREE.SphereGeometry(r, 24, 18);
      const mat = new THREE.MeshStandardMaterial({
        color: n.isRoot ? 0xd4d4d4 : 0x262626,
        emissive: 0x000000,
        roughness: 0.35,
        metalness: 0.45,
        transparent: true,
        opacity: 1
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(n.x3 || 0, n.y3 || 0, n.z3 || 0);
      mesh.scale.setScalar(0.01);
      mesh.userData = { nodeId: n.id, radius: r };
      nodeGroup.add(mesh);

      let cage = null;
      if (n.isRoot) {
        const cageGeo = new THREE.IcosahedronGeometry(r + 2.2, 0);
        const cageWire = new THREE.WireframeGeometry(cageGeo);
        cage = new THREE.LineSegments(
          cageWire,
          new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 })
        );
        mesh.add(cage);
      }

      const haloGeo = new THREE.RingGeometry(r + 2.4, r + 3.4, 32);
      const haloMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0
      });
      const halo = new THREE.Mesh(haloGeo, haloMat);
      mesh.add(halo);

      let labelEl = null;
      if (labelsLayer) {
        labelEl = document.createElement('div');
        labelEl.className =
          'absolute -translate-x-1/2 font-sans text-[10px] px-1.5 py-0.5 rounded border whitespace-nowrap transition-opacity duration-150';
        const shortText = n.id.length > 22 ? n.id.slice(0, 20) + '…' : n.id;
        labelEl.textContent = shortText;
        labelsLayer.appendChild(labelEl);
      }

      nodeVisuals.set(n.id, {
        mesh,
        halo,
        haloMat,
        cage,
        mat,
        radius: r,
        labelEl,
        spawnAt: nowMs + idx * 18,
        currentScale: 0.01
      });
    });

    // Compute parallel/reciprocal edge curve offsets
    const pairGroups = {};
    G.edges.forEach((e, idx) => {
      const key = e.source < e.target ? `${e.source}||${e.target}` : `${e.target}||${e.source}`;
      (pairGroups[key] = pairGroups[key] || []).push(idx);
    });
    const offsets = new Array(G.edges.length).fill(0);
    Object.values(pairGroups).forEach(indices => {
      if (indices.length === 1) {
        offsets[indices[0]] = 8; // Subtle arc for depth even on single edges
        return;
      }
      indices.forEach((ei, k) => {
        const step = Math.floor(k / 2) + 1;
        offsets[ei] = (k % 2 === 0 ? 1 : -1) * step * 20;
      });
    });

    G.edges.forEach((e, idx) => {
      const lineMat = new THREE.LineBasicMaterial({
        color: 0x525252,
        transparent: true,
        opacity: 0.72
      });
      const lineGeo = new THREE.BufferGeometry();
      const lineMesh = new THREE.Line(lineGeo, lineMat);
      edgeGroup.add(lineMesh);

      const arrowGeo = new THREE.ConeGeometry(2.1, 6.2, 10);
      const arrowMat = new THREE.MeshBasicMaterial({
        color: 0x737373,
        transparent: true,
        opacity: 0.85
      });
      const arrowMesh = new THREE.Mesh(arrowGeo, arrowMat);
      edgeGroup.add(arrowMesh);

      let edgeLabelEl = null;
      if (labelsLayer) {
        edgeLabelEl = document.createElement('div');
        edgeLabelEl.className =
          'absolute -translate-x-1/2 -translate-y-1/2 font-mono text-[8.5px] px-1.5 py-0.5 rounded-full border whitespace-nowrap';
        edgeLabelEl.textContent = e.predicate;
        labelsLayer.appendChild(edgeLabelEl);
      }

      edgeVisuals.push({
        id: e.id,
        source: e.source,
        target: e.target,
        predicate: e.predicate,
        arcOffset: offsets[idx],
        curve: null,
        lineMesh,
        lineMat,
        tubeMesh: null,
        tubeMat: null,
        arrowMesh,
        arrowMat,
        labelEl: edgeLabelEl,
        particleMeshes: []
      });
    });

    updateMeshPositions();
    refreshHighlights();
  }

  function updateMeshPositions() {
    if (!initialized) return;

    G.nodes.forEach(n => {
      const vis = nodeVisuals.get(n.id);
      if (vis) vis.mesh.position.set(n.x3 || 0, n.y3 || 0, n.z3 || 0);
    });

    const upAxis = new THREE.Vector3(0, 1, 0);
    edgeVisuals.forEach(ev => {
      const a = G.nodeMap[ev.source];
      const b = G.nodeMap[ev.target];
      const visA = nodeVisuals.get(ev.source);
      const visB = nodeVisuals.get(ev.target);
      if (!a || !b || !visA || !visB) return;

      const pA = visA.mesh.position;
      const pB = visB.mesh.position;
      const dir = new THREE.Vector3().subVectors(pB, pA);
      const dist = dir.length() || 1;
      dir.normalize();

      // Deterministic perpendicular normal using canonical node order
      const p1 = ev.source < ev.target ? pA : pB;
      const p2 = ev.source < ev.target ? pB : pA;
      const canonDir = new THREE.Vector3().subVectors(p2, p1).normalize();
      const refUp = Math.abs(canonDir.y) > 0.85 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
      const perp = new THREE.Vector3().crossVectors(canonDir, refUp).normalize();

      const mid = new THREE.Vector3().addVectors(pA, pB).multiplyScalar(0.5);
      const ctrl = mid.clone().addScaledVector(perp, ev.arcOffset);

      const startPt = pA.clone().addScaledVector(
        new THREE.Vector3().subVectors(ctrl, pA).normalize(),
        visA.radius + 1.2
      );
      const endVec = new THREE.Vector3().subVectors(pB, ctrl).normalize();
      const endPt = pB.clone().addScaledVector(endVec, -(visB.radius + 5.5));

      ev.curve = new THREE.QuadraticBezierCurve3(startPt, ctrl, endPt);
      const pts = ev.curve.getPoints(20);
      ev.lineMesh.geometry.dispose();
      ev.lineMesh.geometry = new THREE.BufferGeometry().setFromPoints(pts);

      if (ev.tubeMesh) {
        ev.tubeMesh.geometry.dispose();
        ev.tubeMesh.geometry = new THREE.TubeGeometry(ev.curve, 20, 0.72, 7, false);
      }

      // Position and orient cone arrowhead right outside target sphere
      const tipPos = pB.clone().addScaledVector(endVec, -(visB.radius + 3.2));
      ev.arrowMesh.position.copy(tipPos);
      ev.arrowMesh.quaternion.setFromUnitVectors(upAxis, endVec);
    });
  }

  function refreshHighlights() {
    if (!initialized) return;

    const hasSearch = Boolean((document.getElementById('graph-search')?.value || '').trim());
    const hasActive = G.activeNodes.size > 0;
    const hoverNeighbors = new Set();

    if (hoverNodeId) {
      hoverNeighbors.add(hoverNodeId);
      G.edges.forEach(e => {
        if (e.source === hoverNodeId) hoverNeighbors.add(e.target);
        if (e.target === hoverNodeId) hoverNeighbors.add(e.source);
      });
    }

    G.nodes.forEach(n => {
      const vis = nodeVisuals.get(n.id);
      if (!vis) return;
      const isLit = G.activeNodes.has(n.id);
      const isMatch = hasSearch && G.searchMatches.has(n.id);
      const isHovered = hoverNodeId === n.id;
      const isHighlight = isLit || isMatch || isHovered;

      let dimmed = false;
      if (hoverNodeId) dimmed = !hoverNeighbors.has(n.id) && !isLit;
      else if (hasSearch) dimmed = !isMatch && !isLit;
      else if (hasActive) dimmed = !isLit;

      vis.mat.color.setHex(isHighlight ? 0xffffff : (n.isRoot ? 0xd4d4d4 : 0x262626));
      vis.mat.emissive.setHex(isHighlight ? 0xffffff : 0x000000);
      vis.mat.emissiveIntensity = isHighlight ? 0.65 : 0;
      vis.mat.opacity = dimmed ? 0.2 : 1;
      vis.haloMat.opacity = isHighlight ? 0.85 : 0;
      if (vis.cage) {
        vis.cage.material.opacity = dimmed ? 0.14 : (isHighlight ? 0.95 : 0.58);
      }

      if (vis.labelEl) {
        if (isHighlight) {
          vis.labelEl.style.background = '#ffffff';
          vis.labelEl.style.color = '#000000';
          vis.labelEl.style.borderColor = '#ffffff';
          vis.labelEl.style.fontWeight = '700';
        } else {
          vis.labelEl.style.background = 'rgba(5, 5, 5, 0.9)';
          vis.labelEl.style.color = '#e5e5e5';
          vis.labelEl.style.borderColor = '#262626';
          vis.labelEl.style.fontWeight = '500';
        }
        vis.labelEl.dataset.dimmed = dimmed ? '1' : '0';
      }
    });

    edgeVisuals.forEach(ev => {
      const isLit = G.activeEdges.has(ev.id);
      const touchesHover = hoverNodeId && (ev.source === hoverNodeId || ev.target === hoverNodeId);
      const touchesMatch = hasSearch && (G.searchMatches.has(ev.source) || G.searchMatches.has(ev.target));
      const isHighlight = isLit || touchesHover;

      let dimmed = false;
      if (hoverNodeId) dimmed = !touchesHover && !isLit;
      else if (hasSearch) dimmed = !touchesMatch && !isLit;
      else if (hasActive) dimmed = !isLit;

      ev.lineMat.color.setHex(isHighlight ? 0xffffff : 0x4b4b4b);
      ev.lineMat.opacity = dimmed ? 0.15 : (isHighlight ? 1 : 0.72);
      ev.arrowMat.color.setHex(isHighlight ? 0xffffff : 0x737373);
      ev.arrowMat.opacity = dimmed ? 0.16 : (isHighlight ? 1 : 0.88);

      // Show glowing 3D tube + dual staggered proof particles for active proof edges
      if (isLit && ev.curve) {
        if (!ev.tubeMesh) {
          ev.tubeMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95 });
          ev.tubeMesh = new THREE.Mesh(
            new THREE.TubeGeometry(ev.curve, 20, 0.72, 7, false),
            ev.tubeMat
          );
          edgeGroup.add(ev.tubeMesh);
        }
        if (!ev.particleMeshes.length) {
          for (let pIdx = 0; pIdx < 2; pIdx++) {
            const pMesh = new THREE.Mesh(
              new THREE.SphereGeometry(pIdx === 0 ? 2.2 : 1.5, 12, 12),
              new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: pIdx === 0 ? 1 : 0.72 })
            );
            particleGroup.add(pMesh);
            ev.particleMeshes.push(pMesh);
          }
        }
      } else {
        if (ev.tubeMesh) {
          edgeGroup.remove(ev.tubeMesh);
          ev.tubeMesh.geometry.dispose();
          ev.tubeMat.dispose();
          ev.tubeMesh = null;
          ev.tubeMat = null;
        }
        if (ev.particleMeshes.length) {
          ev.particleMeshes.forEach(pMesh => {
            particleGroup.remove(pMesh);
            pMesh.geometry.dispose();
            pMesh.material.dispose();
          });
          ev.particleMeshes = [];
        }
      }

      if (ev.labelEl) {
        if (isHighlight) {
          ev.labelEl.style.background = '#ffffff';
          ev.labelEl.style.color = '#000000';
          ev.labelEl.style.borderColor = '#ffffff';
          ev.labelEl.style.fontWeight = '700';
        } else {
          ev.labelEl.style.background = 'rgba(5, 5, 5, 0.88)';
          ev.labelEl.style.color = '#a3a3a3';
          ev.labelEl.style.borderColor = '#262626';
          ev.labelEl.style.fontWeight = '500';
        }
        ev.labelEl.dataset.dimmed = dimmed ? '1' : '0';
      }
    });
  }

  function updateProjectedLabels() {
    if (!initialized || G.mode !== '3d') return;
    const { w, h } = getContainerSize();
    const proj = new THREE.Vector3();

    G.nodes.forEach(n => {
      const vis = nodeVisuals.get(n.id);
      if (!vis || !vis.labelEl) return;
      proj.copy(vis.mesh.position);
      proj.y -= vis.radius + 4;
      proj.project(camera);

      if (proj.z > 1 || proj.z < -1) {
        vis.labelEl.style.display = 'none';
        return;
      }
      const sx = (proj.x * 0.5 + 0.5) * w;
      const sy = (-proj.y * 0.5 + 0.5) * h;
      if (sx < -60 || sx > w + 60 || sy < -30 || sy > h + 30) {
        vis.labelEl.style.display = 'none';
        return;
      }

      vis.labelEl.style.display = 'block';
      vis.labelEl.style.left = `${sx.toFixed(1)}px`;
      vis.labelEl.style.top = `${sy.toFixed(1)}px`;
      vis.labelEl.style.zIndex = String(Math.round((1 - proj.z) * 1000));
      vis.labelEl.style.opacity = vis.labelEl.dataset.dimmed === '1' ? '0.2' : '0.96';
    });

    edgeVisuals.forEach(ev => {
      if (!ev.labelEl) return;
      if (!G.showLabels || !ev.curve) {
        ev.labelEl.style.display = 'none';
        return;
      }
      proj.copy(ev.curve.getPoint(0.5));
      proj.project(camera);
      if (proj.z > 1 || proj.z < -1) {
        ev.labelEl.style.display = 'none';
        return;
      }
      const sx = (proj.x * 0.5 + 0.5) * w;
      const sy = (-proj.y * 0.5 + 0.5) * h;
      ev.labelEl.style.display = 'block';
      ev.labelEl.style.left = `${sx.toFixed(1)}px`;
      ev.labelEl.style.top = `${sy.toFixed(1)}px`;
      ev.labelEl.style.zIndex = String(Math.round((1 - proj.z) * 900));
      ev.labelEl.style.opacity = ev.labelEl.dataset.dimmed === '1' ? '0.16' : '0.88';
    });
  }

  function startRenderLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    const loop = timeMs => {
      rafId = requestAnimationFrame(loop);
      if (!initialized || G.mode !== '3d') return;

      if (simRunning) stepForce3D();

      // Smooth camera fly-to / fit interpolation
      if (camState.goalTarget && camState.target) {
        camState.target.lerp(camState.goalTarget, 0.14);
        if (camState.target.distanceTo(camState.goalTarget) < 0.35) {
          camState.target.copy(camState.goalTarget);
          camState.goalTarget = null;
        }
      }
      if (camState.goalRadius !== null) {
        camState.radius += (camState.goalRadius - camState.radius) * 0.14;
        if (Math.abs(camState.goalRadius - camState.radius) < 0.4) {
          camState.radius = camState.goalRadius;
          camState.goalRadius = null;
        }
        updateGraphHUD();
      }

      if (camState.autoSpin && !camState.dragging && !camState.panning && !hoverNodeId) {
        camState.theta += 0.0024;
      }
      updateCameraPosition();

      // Animate node spawn, hover scale easing, root cage spin, and pulsing active halos
      const nowMs = performance.now();
      const pulseFactor = 1 + Math.sin(timeMs * 0.005) * 0.14;
      nodeVisuals.forEach((vis, id) => {
        const spawnElapsed = Math.max(0, Math.min(1, (nowMs - vis.spawnAt) / 280));
        const easedSpawn = 1 - Math.pow(1 - spawnElapsed, 3);
        const targetScale = (hoverNodeId === id ? 1.22 : (G.activeNodes.has(id) ? 1.08 : 1.0)) * easedSpawn;
        vis.currentScale += (targetScale - vis.currentScale) * 0.18;
        vis.mesh.scale.setScalar(Math.max(0.01, vis.currentScale));

        if (vis.cage) {
          vis.cage.rotation.y += 0.008;
          vis.cage.rotation.x += 0.004;
        }
        if (vis.halo) {
          vis.halo.quaternion.copy(camera.quaternion);
          vis.halo.scale.setScalar(G.activeNodes.has(id) ? pulseFactor : 1);
        }
      });

      // Animate staggered proof particles along active curves
      const t = (timeMs * 0.00068) % 1;
      edgeVisuals.forEach(ev => {
        if (ev.particleMeshes.length && ev.curve) {
          ev.particleMeshes.forEach((pMesh, pIdx) => {
            const ptT = (t + pIdx * 0.5) % 1;
            pMesh.position.copy(ev.curve.getPoint(ptT));
          });
        }
      });

      // Hover raycast check when pointer is idle over canvas
      if (!camState.dragging && !camState.panning) {
        const hitId = pickNodeAtPointer();
        if (hitId !== hoverNodeId) {
          hoverNodeId = hitId;
          const box = document.getElementById('kg-3d-container');
          if (box) box.style.cursor = hitId ? 'pointer' : 'grab';
          refreshHighlights();
        }
      }

      if (ambientField) ambientField.rotation.y += 0.0005;

      renderer.render(scene, camera);
      updateProjectedLabels();
    };
    loop(0);
  }

  function syncFromGraph(layoutType) {
    if (!initScene()) return false;
    layoutNodes3D(layoutType || G.layout);
    rebuildSceneObjects();
    if (!simRunning && !G.userInteracted) fitToView(false);
    return true;
  }

  function setLayout(layoutType) {
    if (!initScene()) return false;
    layoutNodes3D(layoutType);
    updateMeshPositions();
    if (layoutType !== 'force') fitToView(false);
    return true;
  }

  function zoom(factor) {
    camState.goalRadius = null;
    camState.radius = Math.max(95, Math.min(820, camState.radius * factor));
    G.userInteracted = true;
    updateGraphHUD();
  }

  function getZoomPercent() {
    return Math.round((360 / camState.radius) * 100);
  }

  function fitToView(markInteracted = false) {
    if (!initialized || !G.nodes.length || !camState.target) return;
    if (markInteracted) G.userInteracted = false;

    const box = new THREE.Box3();
    G.nodes.forEach(n => {
      box.expandByPoint(new THREE.Vector3(n.x3 || 0, n.y3 || 0, n.z3 || 0));
    });
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(80, size.x, size.y, size.z);
    camState.goalTarget = center;
    camState.goalRadius = Math.max(150, Math.min(720, maxDim * 1.48));
  }

  function focusNode(nodeId) {
    const n = G.nodeMap[nodeId];
    if (!n || !camState.target) return;
    camState.goalTarget = new THREE.Vector3(n.x3 || 0, n.y3 || 0, n.z3 || 0);
    camState.goalRadius = Math.min(camState.radius, 225);
    G.userInteracted = true;
  }

  function toggleSpin() {
    camState.autoSpin = !camState.autoSpin;
    return camState.autoSpin;
  }

  function isSpinning() {
    return camState.autoSpin;
  }

  function resize() {
    if (!initialized || !renderer || !camera) return;
    const { w, h } = getContainerSize();
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }

  function exportPNG() {
    if (!initialized || !renderer || !scene || !camera) return;
    renderer.render(scene, camera);
    const dataUrl = renderer.domElement.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = 'symbolic-knowledge-graph-3d.png';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  return {
    isSupported,
    syncFromGraph,
    setLayout,
    refreshHighlights,
    zoom,
    getZoomPercent,
    fitToView,
    focusNode,
    toggleSpin,
    isSpinning,
    resize,
    exportPNG
  };
})();
