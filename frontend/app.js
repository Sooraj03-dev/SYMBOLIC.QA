/* ============================================================================
   SYMBOLIC.QA FRONTEND CONTROLLER
   Communicates with the Python FastAPI backend while preserving the monochrome
   Swiss UI, interactive SVG knowledge graph, and proof trace animations.
   ============================================================================ */

// Configure PDF.js Worker
if (window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

// Resolve API base URL automatically whether served by FastAPI or a separate dev server
const API_BASE = (() => {
  if (window.location.protocol === 'file:') return 'http://127.0.0.1:8000';
  const separateDevPorts = new Set(['5500', '5173', '3000', '4173']);
  if (separateDevPorts.has(window.location.port)) return 'http://127.0.0.1:8000';
  return '';
})();

/* ============================================================================
   1. GLOBAL CLIENT VIEW STATE (SYNCHRONIZED WITH PYTHON BACKEND)
   ============================================================================ */
let KB = {
  facts: [],
  rules: [],
  entities: [],
  adj: {},
  inDegree: {},
  outDegree: {},
  graph: { nodes: [], edges: [], truncated: false }
};

let factsFilterSeq = 0;
let factsFilterTimer = null;
let rulesFilterSeq = 0;
let rulesFilterTimer = null;

// Graph Engine State
const G = {
  mode: (typeof Graph3D !== 'undefined' && Graph3D.isSupported()) ? '3d' : '2d',
  layout: 'force',          // 'force' | 'hierarchical' | 'circular'
  showLabels: true,
  nodes: [],                // { id, x, y, vx, vy, isRoot }
  nodeMap: {},
  edges: [],                // { id, source, target, predicate }
  scale: 1,
  tx: 0,
  ty: 0,
  panning: false,
  panStart: { x: 0, y: 0 },
  dragNode: null,
  dragMoved: false,
  panMoved: false,
  hoverNodeId: null,
  userInteracted: false,
  fullscreen: false,
  simRunning: false,
  simFrame: null,
  activeNodes: new Set(),
  activeEdges: new Set(),
  searchMatches: new Set(),
  activePathOrder: []
};

/* ============================================================================
   2. HTTP API CLIENT HELPERS
   ============================================================================ */
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function apiFetch(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers
  });

  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const errBody = await response.json();
      if (errBody && errBody.detail) detail = errBody.detail;
    } catch (_) {
      // Keep status fallback if response body is not JSON
    }
    throw new Error(detail);
  }
  return response.json();
}

function animateCounter(id, targetValue) {
  const el = document.getElementById(id);
  if (!el) return;
  const start = parseInt(el.textContent, 10) || 0;
  const target = Number(targetValue) || 0;
  if (start === target) {
    el.textContent = target;
    return;
  }
  const duration = 280;
  const t0 = performance.now();
  function tick(now) {
    const p = Math.min(1, (now - t0) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = Math.round(start + (target - start) * eased);
    if (p < 1) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

function applyKBResponse(data, updateTextarea = false) {
  KB = {
    facts: data.facts || [],
    rules: data.rules || [],
    entities: data.entities || [],
    adj: data.adj || {},
    inDegree: data.inDegree || {},
    outDegree: data.outDegree || {},
    graph: data.graph || { nodes: [], edges: [], truncated: false }
  };

  if (updateTextarea && typeof data.raw_text === 'string') {
    document.getElementById('doc-textarea').value = data.raw_text;
  }

  animateCounter('hdr-facts', KB.facts.length);
  animateCounter('hdr-rules', KB.rules.length);
  animateCounter('hdr-entities', KB.entities.length);
  animateCounter('count-facts', KB.facts.length);
  animateCounter('count-rules', KB.rules.length);

  const suffix = KB.graph.truncated ? ' (graph capped at 28 nodes)' : '';
  document.getElementById('parse-feedback').textContent =
    `Extracted ${KB.facts.length} triples & ${KB.rules.length} rules in ${Number(data.parse_time_ms).toFixed(2)} ms.${suffix}`;

  renderFactsTable();
  renderRulesList();
  renderSuggestedQuestions(data.suggested_questions || []);
  initGraphData(KB.graph);
}

/* ============================================================================
   3. REAL PDF.JS & TXT UPLOAD HANDLER -> BACKEND INGESTION
   ============================================================================ */
const dropzone = document.getElementById('dropzone');
dropzone.addEventListener('dragover', e => { e.preventDefault(); dropzone.classList.add('dropzone-active'); });
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dropzone-active'));
dropzone.addEventListener('drop', e => {
  e.preventDefault();
  dropzone.classList.remove('dropzone-active');
  if (e.dataTransfer.files && e.dataTransfer.files[0]) {
    processUploadedFile(e.dataTransfer.files[0]);
  }
});

function handleFileSelect(e) {
  if (e.target.files && e.target.files[0]) {
    processUploadedFile(e.target.files[0]);
  }
}

async function processUploadedFile(file) {
  const statusBar = document.getElementById('upload-status-bar');
  const fnEl = document.getElementById('upload-filename');
  const metEl = document.getElementById('upload-metrics');

  statusBar.classList.remove('hidden');
  fnEl.textContent = file.name;
  metEl.textContent = 'Extracting text...';

  try {
    let extractedText = '';
    let pageCount = 1;
    const isPdf = file.name.toLowerCase().endsWith('.pdf');

    if (isPdf) {
      if (!window.pdfjsLib) {
        throw new Error('PDF.js library failed to load.');
      }
      const arrayBuffer = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
      pageCount = pdf.numPages;
      const pagesText = [];

      for (let i = 1; i <= pageCount; i++) {
        metEl.textContent = `Extracting page ${i} / ${pageCount}...`;
        const page = await pdf.getPage(i);
        const content = await page.getTextContent();
        const strings = content.items.map(item => item.str);
        pagesText.push(strings.join(' '));
      }
      extractedText = pagesText.join('\n');
    } else {
      extractedText = await file.text();
    }

    metEl.textContent = 'Parsing on Python backend...';
    document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));

    const data = await apiFetch('/api/kb/build', {
      method: 'POST',
      body: JSON.stringify({
        text: extractedText,
        source_name: file.name,
        page_count: pageCount,
        normalize_pdf: isPdf
      })
    });

    applyKBResponse(data, true);
    metEl.textContent =
      `${pageCount} pg · ${data.char_count} chars · ${KB.facts.length} facts · ${KB.rules.length} rules`;
  } catch (err) {
    metEl.textContent = `Error reading file: ${err.message}`;
  }
}

/* ============================================================================
   4. KNOWLEDGE BASE BUILDING & PRESET LOADING
   ============================================================================ */
function setGraphLoading(isLoading) {
  const bar = document.getElementById('graph-loading-bar');
  if (bar) bar.classList.toggle('hidden', !isLoading);
}

async function buildKnowledgeBase() {
  const text = document.getElementById('doc-textarea').value;
  const feedbackEl = document.getElementById('parse-feedback');
  feedbackEl.textContent = 'Parsing via FastAPI backend...';
  setGraphLoading(true);

  try {
    const data = await apiFetch('/api/kb/build', {
      method: 'POST',
      body: JSON.stringify({
        text,
        source_name: 'custom',
        page_count: 1,
        normalize_pdf: false
      })
    });
    applyKBResponse(data, false);
  } catch (err) {
    feedbackEl.textContent = `Build error: ${err.message}`;
  } finally {
    setGraphLoading(false);
  }
}

async function loadPreset(key) {
  document.getElementById('upload-status-bar').classList.add('hidden');
  document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
  const activeBtn = document.getElementById(`preset-${key}`);
  if (activeBtn) activeBtn.classList.add('active');

  document.getElementById('parse-feedback').textContent = 'Loading preset from backend...';
  setGraphLoading(true);

  try {
    const data = await apiFetch(`/api/presets/${encodeURIComponent(key)}/load`, {
      method: 'POST'
    });
    applyKBResponse(data, true);
  } catch (err) {
    document.getElementById('parse-feedback').textContent = `Preset error: ${err.message}`;
  } finally {
    setGraphLoading(false);
  }
}

function renderSuggestedQuestions(suggestions) {
  const container = document.getElementById('suggested-questions');
  container.innerHTML = '';

  suggestions.slice(0, 5).forEach(item => {
    const btn = document.createElement('button');
    btn.className =
      'w-full text-left px-3 py-2 rounded bg-void border border-hairline hover:border-stark transition flex items-center justify-between gap-2 group';
    btn.addEventListener('click', () => askSuggested(item.q));

    const qSpan = document.createElement('span');
    qSpan.className = 'font-mono text-xs text-silver group-hover:text-stark truncate';
    qSpan.textContent = item.q;

    const tagSpan = document.createElement('span');
    tagSpan.className = 'font-mono text-[9px] px-1.5 py-0.5 rounded border border-hairline text-silver shrink-0';
    tagSpan.textContent = item.tag;

    btn.appendChild(qSpan);
    btn.appendChild(tagSpan);
    container.appendChild(btn);
  });
}

function askSuggested(q) {
  document.getElementById('query-input').value = q;
  runQuery();
}

/* ============================================================================
   5. INTERACTIVE KNOWLEDGE GRAPH (FORCE, HIERARCHICAL, CIRCULAR + PARTICLES)
   ============================================================================ */
function getSvgDimensions() {
  const svg = document.getElementById('kg-svg');
  const rect = svg ? svg.getBoundingClientRect() : null;
  return {
    w: (rect && rect.width) ? rect.width : 660,
    h: (rect && rect.height) ? rect.height : 440
  };
}

function updateGraphHUD() {
  const hud = document.getElementById('graph-hud');
  if (hud) {
    const zoomPct = (G.mode === '3d' && typeof Graph3D !== 'undefined')
      ? Graph3D.getZoomPercent()
      : Math.round(G.scale * 100);
    hud.textContent = `${G.nodes.length} nodes · ${G.edges.length} edges · ${zoomPct}%`;
  }
  const clearBtn = document.getElementById('btn-clear-path');
  if (clearBtn) {
    clearBtn.classList.toggle('hidden', G.activeNodes.size === 0 && G.activeEdges.size === 0);
  }
}

function setGraphMode(mode, shouldSync = true) {
  if (mode === '3d' && (typeof Graph3D === 'undefined' || !Graph3D.isSupported())) {
    mode = '2d';
  }
  G.mode = mode;

  const is3D = mode === '3d';
  const box3d = document.getElementById('kg-3d-container');
  const svg2d = document.getElementById('kg-svg');
  const btn3d = document.getElementById('mode-3d');
  const btn2d = document.getElementById('mode-2d');
  const spinBtn = document.getElementById('btn-3d-spin');
  const hint = document.getElementById('graph-controls-hint');

  if (box3d) box3d.classList.toggle('hidden', !is3D);
  if (svg2d) svg2d.classList.toggle('hidden', is3D);
  if (spinBtn) spinBtn.classList.toggle('hidden', !is3D);
  if (btn3d) {
    btn3d.className = is3D
      ? 'mode-btn px-2 py-0.5 rounded font-mono text-[10px] bg-stark text-void font-bold transition'
      : 'mode-btn px-2 py-0.5 rounded font-mono text-[10px] text-silver hover:text-stark transition';
  }
  if (btn2d) {
    btn2d.className = !is3D
      ? 'mode-btn px-2 py-0.5 rounded font-mono text-[10px] bg-stark text-void font-bold transition'
      : 'mode-btn px-2 py-0.5 rounded font-mono text-[10px] text-silver hover:text-stark transition';
  }
  if (hint) {
    hint.textContent = is3D
      ? 'Drag to orbit · Shift+Drag to pan · Scroll to zoom · Click node to inspect'
      : 'Hover node to trace · Drag nodes · Scroll to zoom · Drag canvas to pan';
  }

  if (!shouldSync) return;

  if (is3D) {
    stopForceSimulation();
    Graph3D.resize();
    Graph3D.syncFromGraph(G.layout);
  } else {
    if (G.layout === 'force') startForceSimulation();
    else applyStaticLayout(G.layout);
  }
  updateGraphHUD();
}

function toggle3DSpin() {
  if (typeof Graph3D === 'undefined') return;
  const active = Graph3D.toggleSpin();
  const btn = document.getElementById('btn-3d-spin');
  if (btn) btn.classList.toggle('active', active);
}

function exportGraphDiagram() {
  if (G.mode === '3d' && typeof Graph3D !== 'undefined') {
    Graph3D.exportPNG();
  } else {
    exportGraphSVG();
  }
}

function applyViewportTransform() {
  const vp = document.getElementById('kg-viewport');
  if (vp) vp.setAttribute('transform', `translate(${G.tx}, ${G.ty}) scale(${G.scale})`);
  updateGraphHUD();
}

function initGraphData(graphPayload) {
  const { w, h } = getSvgDimensions();

  G.activeNodes.clear();
  G.activeEdges.clear();
  G.searchMatches.clear();
  G.hoverNodeId = null;
  G.userInteracted = false;
  G.activePathOrder = [];
  const graphSearchEl = document.getElementById('graph-search');
  if (graphSearchEl && graphSearchEl.value.trim()) {
    setTimeout(() => handleGraphSearchInput(), 0);
  } else {
    const cnt = document.getElementById('graph-search-count');
    if (cnt) cnt.textContent = '';
    const clr = document.getElementById('graph-search-clear');
    if (clr) clr.classList.add('hidden');
  }
  closeNodeInspector();

  const graphNodes = (graphPayload && graphPayload.nodes)
    ? graphPayload.nodes
    : KB.entities.slice(0, 28).map(id => ({
        id,
        isRoot: (KB.inDegree[id] || 0) === 0 && (KB.outDegree[id] || 0) > 0
      }));

  const graphEdges = (graphPayload && graphPayload.edges)
    ? graphPayload.edges
    : [];

  const degCount = {};
  graphEdges.forEach(e => {
    degCount[e.source] = (degCount[e.source] || 0) + 1;
    degCount[e.target] = (degCount[e.target] || 0) + 1;
  });

  G.nodes = graphNodes.map((nodeMeta, i) => {
    const angle = (2 * Math.PI * i) / Math.max(1, graphNodes.length);
    const r = Math.min(w, h) * 0.34;
    const deg = degCount[nodeMeta.id] || 0;
    const isRoot = Boolean(nodeMeta.isRoot);
    return {
      id: nodeMeta.id,
      x: w / 2 + r * Math.cos(angle) + (Math.random() - 0.5) * 18,
      y: h / 2 + r * Math.sin(angle) + (Math.random() - 0.5) * 18,
      vx: 0,
      vy: 0,
      isRoot,
      degree: deg,
      radius: Math.min(19, Math.max(isRoot ? 15 : 12, 11 + Math.floor(deg * 0.9)))
    };
  });

  G.nodeMap = {};
  G.nodes.forEach(n => { G.nodeMap[n.id] = n; });

  G.edges = graphEdges.map(e => ({
    id: e.id,
    source: e.source,
    target: e.target,
    predicate: e.predicate
  }));

  G.scale = 1;
  G.tx = 0;
  G.ty = 0;

  if (G.mode === '3d' && typeof Graph3D !== 'undefined' && Graph3D.syncFromGraph(G.layout)) {
    stopForceSimulation();
    updateGraphHUD();
  } else {
    G.mode = '2d';
    setGraphMode('2d');
  }
}

function setGraphLayout(layout) {
  G.layout = layout;
  G.userInteracted = false;
  document.querySelectorAll('.layout-btn').forEach(b => b.classList.remove('active'));
  document.getElementById(`layout-${layout}`).classList.add('active');

  if (G.mode === '3d' && typeof Graph3D !== 'undefined') {
    Graph3D.setLayout(layout);
    return;
  }

  if (layout === 'force') {
    startForceSimulation();
  } else {
    stopForceSimulation();
    applyStaticLayout(layout);
  }
}

function applyStaticLayout(type) {
  const { w, h } = getSvgDimensions();
  if (!G.nodes.length) {
    renderSVG();
    return;
  }

  if (type === 'circular') {
    const r = Math.max(Math.min(w, h) * 0.38, G.nodes.length * 14);
    // Order nodes by BFS traversal so connected entities sit adjacent around the ring
    const ordered = [];
    const seen = new Set();
    const adjUndir = {};
    G.edges.forEach(e => {
      (adjUndir[e.source] = adjUndir[e.source] || []).push(e.target);
      (adjUndir[e.target] = adjUndir[e.target] || []).push(e.source);
    });
    const seeds = [...G.nodes].sort((a, b) => (b.isRoot - a.isRoot) || (b.degree - a.degree));
    for (const seed of seeds) {
      if (seen.has(seed.id)) continue;
      const q = [seed.id];
      seen.add(seed.id);
      while (q.length) {
        const cur = q.shift();
        ordered.push(cur);
        for (const nxt of (adjUndir[cur] || [])) {
          if (!seen.has(nxt)) {
            seen.add(nxt);
            q.push(nxt);
          }
        }
      }
    }
    ordered.forEach((id, i) => {
      const n = G.nodeMap[id];
      if (!n) return;
      const angle = (2 * Math.PI * i) / Math.max(1, ordered.length) - Math.PI / 2;
      n.x = w / 2 + r * Math.cos(angle);
      n.y = h / 2 + r * Math.sin(angle);
    });
  } else if (type === 'hierarchical') {
    // Longest-path DAG layering across all connected components with cycle guard
    const outMap = {};
    const inMap = {};
    const inDeg = {};
    G.nodes.forEach(n => {
      outMap[n.id] = [];
      inMap[n.id] = [];
      inDeg[n.id] = 0;
    });
    G.edges.forEach(e => {
      if (outMap[e.source] && inMap[e.target]) {
        outMap[e.source].push(e.target);
        inMap[e.target].push(e.source);
        inDeg[e.target]++;
      }
    });

    const depth = {};
    G.nodes.forEach(n => { depth[n.id] = 0; });
    const remaining = new Set(G.nodes.map(n => n.id));
    const q = G.nodes.filter(n => inDeg[n.id] === 0).map(n => n.id);

    while (remaining.size > 0) {
      if (!q.length) {
        // Break cycles deterministically by choosing lowest remaining in-degree node
        const nextSeed = Array.from(remaining).sort((a, b) => inDeg[a] - inDeg[b])[0];
        q.push(nextSeed);
      }
      const cur = q.shift();
      if (!remaining.has(cur)) continue;
      remaining.delete(cur);
      for (const nxt of (outMap[cur] || [])) {
        if (remaining.has(nxt)) {
          depth[nxt] = Math.max(depth[nxt], depth[cur] + 1);
          inDeg[nxt]--;
          if (inDeg[nxt] <= 0) q.push(nxt);
        }
      }
    }

    const layers = {};
    G.nodes.forEach(n => {
      const d = depth[n.id] || 0;
      (layers[d] = layers[d] || []).push(n.id);
    });

    const depthKeys = Object.keys(layers).map(Number).sort((a, b) => a - b);
    const layerSpacingY = Math.max(95, (h - 110) / Math.max(1, depthKeys.length - 1));
    const xPos = {};

    depthKeys.forEach((d, layerIdx) => {
      const row = layers[d];
      if (layerIdx > 0) {
        // Barycenter sort by average parent X position to reduce edge crossings
        row.sort((a, b) => {
          const avg = id => {
            const parents = inMap[id].filter(p => xPos[p] !== undefined);
            if (!parents.length) return 0;
            return parents.reduce((s, p) => s + xPos[p], 0) / parents.length;
          };
          return avg(a) - avg(b);
        });
      }
      const colSpacing = Math.max(135, (w - 100) / Math.max(1, row.length));
      const rowWidth = (row.length - 1) * colSpacing;
      const startX = w / 2 - rowWidth / 2;
      const y = 60 + layerIdx * layerSpacingY;

      row.forEach((id, idx) => {
        const x = startX + idx * colSpacing;
        xPos[id] = x;
        if (G.nodeMap[id]) {
          G.nodeMap[id].x = x;
          G.nodeMap[id].y = y;
        }
      });
    });
  }

  renderSVG();
  fitGraphToView(false);
}

function stopForceSimulation() {
  G.simRunning = false;
  if (G.simFrame) cancelAnimationFrame(G.simFrame);
}

function rerunPhysics() {
  G.userInteracted = false;
  if (G.mode === '3d' && typeof Graph3D !== 'undefined') {
    if (G.layout !== 'force') {
      setGraphLayout('force');
    } else {
      Graph3D.syncFromGraph('force');
    }
    return;
  }
  if (G.layout !== 'force') setGraphLayout('force');
  else startForceSimulation();
}

function startForceSimulation() {
  stopForceSimulation();
  G.simRunning = true;
  let ticks = 0;

  const { w, h } = getSvgDimensions();
  const cx = w / 2;
  const cy = h / 2;
  const nodeCount = Math.max(1, G.nodes.length);
  const repulsionK = nodeCount > 14 ? 4600 : 3800;
  const idealEdgeLen = nodeCount > 14 ? 155 : 140;

  function step() {
    if (!G.simRunning) return;
    ticks++;

    for (let i = 0; i < G.nodes.length; i++) {
      for (let j = i + 1; j < G.nodes.length; j++) {
        const a = G.nodes[i], b = G.nodes[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const dist = Math.max(24, Math.hypot(dx, dy));
        const force = repulsionK / (dist * dist);
        // Extra horizontal spacing penalty when labels are vertically close
        const labelPad = (Math.abs(dy) < 34 && Math.abs(dx) < 110) ? 1.45 : 1;
        const fx = (dx / dist) * force * labelPad;
        const fy = (dy / dist) * force;
        a.vx -= fx; a.vy -= fy;
        b.vx += fx; b.vy += fy;
      }
    }

    for (const e of G.edges) {
      const a = G.nodeMap[e.source], b = G.nodeMap[e.target];
      if (!a || !b) continue;
      const dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      const force = (dist - idealEdgeLen) * 0.036;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      a.vx += fx; a.vy += fy;
      b.vx -= fx; b.vy -= fy;
    }

    for (const n of G.nodes) {
      if (G.dragNode === n) continue;
      n.vx += (cx - n.x) * 0.011;
      n.vy += (cy - n.y) * 0.013;
      n.vx *= 0.82;
      n.vy *= 0.82;
      n.x += n.vx;
      n.y += n.vy;
    }

    renderSVG();

    if (ticks < 150 || G.dragNode) {
      G.simFrame = requestAnimationFrame(step);
    } else {
      G.simRunning = false;
      if (!G.userInteracted) {
        fitGraphToView(false);
      }
    }
  }
  step();
}

function buildEdgeCurveData() {
  const pairGroups = {};
  G.edges.forEach((e, idx) => {
    const key = e.source < e.target ? `${e.source}||${e.target}` : `${e.target}||${e.source}`;
    (pairGroups[key] = pairGroups[key] || []).push(idx);
  });

  const offsets = new Array(G.edges.length).fill(0);
  Object.values(pairGroups).forEach(indices => {
    const count = indices.length;
    if (count === 1) {
      offsets[indices[0]] = 0;
      return;
    }
    indices.forEach((edgeIdx, k) => {
      const step = Math.floor(k / 2) + 1;
      const sign = k % 2 === 0 ? 1 : -1;
      offsets[edgeIdx] = sign * step * 32;
    });
  });
  return offsets;
}

function applyHoverHighlight(hoverId) {
  G.hoverNodeId = hoverId;
  const svg = document.getElementById('kg-svg');
  if (!svg) return;

  const hasSearch = Boolean((document.getElementById('graph-search')?.value || '').trim());
  const hasActive = G.activeNodes.size > 0;
  const neighbors = new Set();

  if (hoverId) {
    neighbors.add(hoverId);
    G.edges.forEach(e => {
      if (e.source === hoverId) neighbors.add(e.target);
      if (e.target === hoverId) neighbors.add(e.source);
    });
  }

  svg.querySelectorAll('[data-node-id]').forEach(el => {
    const id = el.getAttribute('data-node-id');
    const isLit = G.activeNodes.has(id);
    const isMatch = hasSearch && G.searchMatches.has(id);

    let op = '1';
    if (hoverId) {
      op = (neighbors.has(id) || isLit) ? '1' : '0.18';
    } else if (hasSearch) {
      op = (isMatch || isLit) ? '1' : '0.22';
    } else if (hasActive) {
      op = isLit ? '1' : '0.28';
    }
    el.setAttribute('opacity', op);
  });

  svg.querySelectorAll('[data-edge-id]').forEach(el => {
    const edgeId = el.getAttribute('data-edge-id');
    const src = el.getAttribute('data-source');
    const tgt = el.getAttribute('data-target');
    const isLit = G.activeEdges.has(edgeId);
    const touchesHover = hoverId && (src === hoverId || tgt === hoverId);
    const touchesMatch = hasSearch && (G.searchMatches.has(src) || G.searchMatches.has(tgt));

    let op = '1';
    if (hoverId) {
      op = (touchesHover || isLit) ? '1' : '0.15';
    } else if (hasSearch) {
      op = (touchesMatch || isLit) ? '1' : '0.18';
    } else if (hasActive) {
      op = isLit ? '1' : '0.24';
    }
    el.setAttribute('opacity', op);
  });
}

function renderSVG() {
  const svg = document.getElementById('kg-svg');
  const ns = 'http://www.w3.org/2000/svg';
  svg.innerHTML = '';

  const defs = document.createElementNS(ns, 'defs');
  defs.innerHTML = `
    <filter id="glow-white" x="-40%" y="-40%" width="180%" height="180%">
      <feGaussianBlur stdDeviation="3.5" result="blur" />
      <feMerge>
        <feMergeNode in="blur" />
        <feMergeNode in="SourceGraphic" />
      </feMerge>
    </filter>
    <marker id="arr-dim" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#666666" />
    </marker>
    <marker id="arr-lit" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M 0 1 L 9 5 L 0 9 z" fill="#ffffff" />
    </marker>
  `;
  svg.appendChild(defs);

  const vp = document.createElementNS(ns, 'g');
  vp.setAttribute('id', 'kg-viewport');
  vp.setAttribute('transform', `translate(${G.tx}, ${G.ty}) scale(${G.scale})`);
  svg.appendChild(vp);

  const hasSearchFilter = Boolean((document.getElementById('graph-search')?.value || '').trim());
  const edgeOffsets = buildEdgeCurveData();

  G.edges.forEach((e, idx) => {
    const a = G.nodeMap[e.source], b = G.nodeMap[e.target];
    if (!a || !b) return;

    const isLit = G.activeEdges.has(e.id);
    const ra = (isLit || (hasSearchFilter && G.searchMatches.has(a.id))) ? Math.max(a.radius, 16) : a.radius;
    const rb = (isLit || (hasSearchFilter && G.searchMatches.has(b.id))) ? Math.max(b.radius, 16) : b.radius;

    // Use canonical pair ordering for normal direction so parallel/reciprocal edges bow cleanly apart
    const p1 = a.id < b.id ? a : b;
    const p2 = a.id < b.id ? b : a;
    const pdx = p2.x - p1.x;
    const pdy = p2.y - p1.y;
    const pdist = Math.hypot(pdx, pdy) || 1;
    const offset = edgeOffsets[idx];
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const cx = mx - (pdy / pdist) * offset;
    const cy = my + (pdx / pdist) * offset;

    // Clip curve endpoints cleanly to node circle borders
    const sdx = (offset === 0 ? b.x : cx) - a.x;
    const sdy = (offset === 0 ? b.y : cy) - a.y;
    const sLen = Math.hypot(sdx, sdy) || 1;
    const sx = a.x + (sdx / sLen) * (ra + 2);
    const sy = a.y + (sdy / sLen) * (ra + 2);

    const edx = b.x - (offset === 0 ? a.x : cx);
    const edy = b.y - (offset === 0 ? a.y : cy);
    const eLen = Math.hypot(edx, edy) || 1;
    const ex = b.x - (edx / eLen) * (rb + 8);
    const ey = b.y - (edy / eLen) * (rb + 8);

    const edgeGroup = document.createElementNS(ns, 'g');
    edgeGroup.setAttribute('data-edge-id', e.id);
    edgeGroup.setAttribute('data-source', e.source);
    edgeGroup.setAttribute('data-target', e.target);

    const pathId = `edge-path-${idx}`;
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('id', pathId);
    path.setAttribute('d', `M ${sx} ${sy} Q ${cx} ${cy} ${ex} ${ey}`);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', isLit ? '#ffffff' : '#404040');
    path.setAttribute('stroke-width', isLit ? '2.4' : '1.35');
    path.setAttribute('marker-end', isLit ? 'url(#arr-lit)' : 'url(#arr-dim)');
    if (isLit) path.setAttribute('class', 'graph-edge-active');
    edgeGroup.appendChild(path);

    if (isLit) {
      const particle = document.createElementNS(ns, 'circle');
      particle.setAttribute('r', '3.5');
      particle.setAttribute('fill', '#ffffff');
      particle.setAttribute('filter', 'url(#glow-white)');
      const anim = document.createElementNS(ns, 'animateMotion');
      anim.setAttribute('dur', '1.35s');
      anim.setAttribute('repeatCount', 'indefinite');
      const mpath = document.createElementNS(ns, 'mpath');
      mpath.setAttributeNS('http://www.w3.org/1999/xlink', 'href', `#${pathId}`);
      anim.appendChild(mpath);
      particle.appendChild(anim);
      edgeGroup.appendChild(particle);
    }

    if (G.showLabels) {
      const lx = 0.25 * sx + 0.5 * cx + 0.25 * ex;
      const ly = 0.25 * sy + 0.5 * cy + 0.25 * ey;
      const labelW = e.predicate.length * 5.6 + 12;

      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', lx - labelW / 2);
      rect.setAttribute('y', ly - 7.5);
      rect.setAttribute('width', labelW);
      rect.setAttribute('height', 15);
      rect.setAttribute('rx', 7.5);
      rect.setAttribute('fill', isLit ? '#ffffff' : '#050505');
      rect.setAttribute('stroke', isLit ? '#ffffff' : '#2e2e2e');
      rect.setAttribute('stroke-width', '0.9');
      edgeGroup.appendChild(rect);

      const txt = document.createElementNS(ns, 'text');
      txt.setAttribute('x', lx);
      txt.setAttribute('y', ly + 3);
      txt.setAttribute('text-anchor', 'middle');
      txt.setAttribute('fill', isLit ? '#000000' : '#b3b3b3');
      txt.setAttribute('font-size', '8.5');
      txt.setAttribute('font-family', 'JetBrains Mono, monospace');
      txt.setAttribute('font-weight', isLit ? '700' : '500');
      txt.textContent = e.predicate;
      edgeGroup.appendChild(txt);
    }

    vp.appendChild(edgeGroup);
  });

  G.nodes.forEach(n => {
    const isLit = G.activeNodes.has(n.id);
    const isSearchMatch = hasSearchFilter && G.searchMatches.has(n.id);
    const isHighlighted = isLit || isSearchMatch;
    const nodeR = isHighlighted ? Math.max(n.radius, 16) : n.radius;

    const g = document.createElementNS(ns, 'g');
    g.setAttribute('class', 'graph-node');
    g.setAttribute('data-node-id', n.id);
    g.setAttribute('transform', `translate(${n.x}, ${n.y})`);

    const tooltip = document.createElementNS(ns, 'title');
    tooltip.textContent = `${n.id} (${n.degree} connection${n.degree === 1 ? '' : 's'}${n.isRoot ? ' · Root' : ''})`;
    g.appendChild(tooltip);

    if (isHighlighted) {
      const halo = document.createElementNS(ns, 'circle');
      halo.setAttribute('class', 'graph-halo-pulse');
      halo.setAttribute('r', nodeR + 5);
      halo.setAttribute('fill', 'none');
      halo.setAttribute('stroke', 'rgba(255,255,255,0.45)');
      halo.setAttribute('stroke-width', '1.3');
      g.appendChild(halo);
    }

    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('class', 'node-ring');
    circle.setAttribute('r', nodeR);
    circle.setAttribute('fill', isHighlighted ? '#ffffff' : '#0a0a0a');
    circle.setAttribute('stroke', isHighlighted ? '#ffffff' : (n.isRoot ? '#ffffff' : '#7a7a7a'));
    circle.setAttribute('stroke-width', isHighlighted || n.isRoot ? '2' : '1.4');
    if (isHighlighted) circle.setAttribute('filter', 'url(#glow-white)');
    g.appendChild(circle);

    if (n.isRoot && !isHighlighted) {
      const core = document.createElementNS(ns, 'circle');
      core.setAttribute('r', '4');
      core.setAttribute('fill', '#ffffff');
      g.appendChild(core);
    }

    // Crisp dark pill behind label text so crossing edges never obscure node names
    const shortLabel = n.id.length > 22 ? n.id.slice(0, 20) + '…' : n.id;
    const pillW = Math.max(40, shortLabel.length * 6.1 + 14);
    const pillY = nodeR + 6;

    const labelBg = document.createElementNS(ns, 'rect');
    labelBg.setAttribute('x', -pillW / 2);
    labelBg.setAttribute('y', pillY);
    labelBg.setAttribute('width', pillW);
    labelBg.setAttribute('height', 17);
    labelBg.setAttribute('rx', 4);
    labelBg.setAttribute('fill', isHighlighted ? '#ffffff' : 'rgba(5, 5, 5, 0.92)');
    labelBg.setAttribute('stroke', isHighlighted ? '#ffffff' : '#262626');
    labelBg.setAttribute('stroke-width', '0.8');
    g.appendChild(labelBg);

    const label = document.createElementNS(ns, 'text');
    label.setAttribute('y', pillY + 11.5);
    label.setAttribute('text-anchor', 'middle');
    label.setAttribute('fill', isHighlighted ? '#000000' : '#e5e5e5');
    label.setAttribute('font-size', isHighlighted ? '10.5' : '10');
    label.setAttribute('font-family', 'Inter, sans-serif');
    label.setAttribute('font-weight', isHighlighted ? '700' : '500');
    label.textContent = shortLabel;
    g.appendChild(label);

    g.addEventListener('mouseenter', () => {
      if (!G.dragNode && !G.panning) applyHoverHighlight(n.id);
    });
    g.addEventListener('mouseleave', () => {
      if (!G.dragNode && !G.panning) applyHoverHighlight(null);
    });
    g.addEventListener('mousedown', e => {
      e.stopPropagation();
      G.dragNode = n;
      G.dragMoved = false;
      G.userInteracted = true;
    });
    g.addEventListener('click', e => {
      e.stopPropagation();
      if (!G.dragMoved) openNodeInspector(n.id);
    });

    vp.appendChild(g);
  });

  applyHoverHighlight(G.hoverNodeId);
  updateGraphHUD();
}

// Graph Pan, Zoom & Node Drag Listeners
const kgSvg = document.getElementById('kg-svg');
kgSvg.addEventListener('wheel', e => {
  e.preventDefault();
  zoomAtClientPoint(e.deltaY < 0 ? 1.1 : 0.9, e.clientX, e.clientY);
}, { passive: false });

kgSvg.addEventListener('mousedown', e => {
  G.panning = true;
  G.panMoved = false;
  G.userInteracted = true;
  G.panStart = { x: e.clientX - G.tx, y: e.clientY - G.ty };
});

kgSvg.addEventListener('click', () => {
  if (!G.panMoved) closeNodeInspector();
});

window.addEventListener('mousemove', e => {
  if (G.dragNode) {
    G.dragMoved = true;
    const rect = kgSvg.getBoundingClientRect();
    G.dragNode.x = (e.clientX - rect.left - G.tx) / G.scale;
    G.dragNode.y = (e.clientY - rect.top - G.ty) / G.scale;
    renderSVG();
  } else if (G.panning) {
    G.panMoved = true;
    G.tx = e.clientX - G.panStart.x;
    G.ty = e.clientY - G.panStart.y;
    applyViewportTransform();
  }
});

window.addEventListener('mouseup', () => {
  G.panning = false;
  G.dragNode = null;
});

function zoomAtClientPoint(factor, clientX, clientY) {
  const rect = kgSvg.getBoundingClientRect();
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  const oldScale = G.scale;
  const newScale = Math.max(0.35, Math.min(2.8, oldScale * factor));
  G.tx = px - ((px - G.tx) / oldScale) * newScale;
  G.ty = py - ((py - G.ty) / oldScale) * newScale;
  G.scale = newScale;
  G.userInteracted = true;
  applyViewportTransform();
}

function zoomGraph(factor) {
  if (G.mode === '3d' && typeof Graph3D !== 'undefined') {
    Graph3D.zoom(1 / factor);
    return;
  }
  const rect = kgSvg.getBoundingClientRect();
  zoomAtClientPoint(factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
}

function fitGraphToView(markInteracted = false) {
  if (G.mode === '3d' && typeof Graph3D !== 'undefined') {
    Graph3D.fitToView(markInteracted);
    return;
  }
  if (!G.nodes.length) {
    G.scale = 1; G.tx = 0; G.ty = 0;
    applyViewportTransform();
    return;
  }
  if (markInteracted) G.userInteracted = false;

  const { w, h } = getSvgDimensions();
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  G.nodes.forEach(n => {
    const halfLabelW = Math.max(40, Math.min(n.id.length, 22) * 3.1 + 12);
    minX = Math.min(minX, n.x - halfLabelW);
    maxX = Math.max(maxX, n.x + halfLabelW);
    minY = Math.min(minY, n.y - n.radius - 10);
    maxY = Math.max(maxY, n.y + n.radius + 32);
  });

  const pad = 36;
  const graphW = Math.max(60, maxX - minX);
  const graphH = Math.max(60, maxY - minY);
  const scale = Math.max(0.4, Math.min(1.65, Math.min((w - pad * 2) / graphW, (h - pad * 2) / graphH)));

  G.scale = scale;
  G.tx = w / 2 - ((minX + maxX) / 2) * scale;
  G.ty = h / 2 - ((minY + maxY) / 2) * scale;
  applyViewportTransform();
}

function clearActivePath() {
  G.activeNodes.clear();
  G.activeEdges.clear();
  G.activePathOrder = [];
  if (G.mode === '3d' && typeof Graph3D !== 'undefined') {
    Graph3D.refreshHighlights();
    updateGraphHUD();
  } else {
    renderSVG();
  }
}

function exportGraphSVG() {
  const svg = document.getElementById('kg-svg');
  if (!svg) return;
  const clone = svg.cloneNode(true);
  const { w, h } = getSvgDimensions();
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', w);
  clone.setAttribute('height', h);

  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('width', '100%');
  bg.setAttribute('height', '100%');
  bg.setAttribute('fill', '#000000');
  clone.insertBefore(bg, clone.firstChild);

  const serializer = new XMLSerializer();
  const blob = new Blob([serializer.serializeToString(clone)], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'symbolic-knowledge-graph.svg';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function toggleGraphFullscreen(forceState) {
  const panel = document.getElementById('kbpanel-graph');
  const btn = document.getElementById('btn-fullscreen');
  if (!panel) return;

  const next = typeof forceState === 'boolean' ? forceState : !G.fullscreen;
  G.fullscreen = next;
  panel.classList.toggle('kg-fullscreen', next);
  document.body.style.overflow = next ? 'hidden' : '';

  if (btn) {
    btn.classList.toggle('active', next);
    btn.textContent = next ? 'EXIT ✕' : '⛶ FULL';
  }

  requestAnimationFrame(() => {
    setTimeout(() => {
      if (G.mode === '3d' && typeof Graph3D !== 'undefined') {
        Graph3D.resize();
        Graph3D.fitToView(false);
      } else {
        renderSVG();
        fitGraphToView(false);
      }
    }, 60);
  });
}

window.addEventListener('keydown', e => {
  if (e.key === 'Escape' && G.fullscreen) {
    toggleGraphFullscreen(false);
  }
});

function toggleEdgeLabels() {
  G.showLabels = !G.showLabels;
  document.getElementById('btn-toggle-labels').classList.toggle('active', G.showLabels);
  if (G.mode === '3d' && typeof Graph3D !== 'undefined') {
    Graph3D.refreshHighlights();
  } else {
    renderSVG();
  }
}

function openNodeInspector(entityId) {
  const card = document.getElementById('node-inspector');
  document.getElementById('insp-title').textContent = entityId;
  const outF = KB.facts.filter(f => f.subject === entityId);
  const inF = KB.facts.filter(f => f.object === entityId);
  const relR = KB.rules.filter(r =>
    r.condition.toLowerCase().includes(entityId.toLowerCase()) ||
    r.conclusion.toLowerCase().includes(entityId.toLowerCase())
  );

  let html = '';
  if (outF.length) {
    html += `<div class="text-silver text-[10px] uppercase">Outgoing (${outF.length})</div>`;
    html += outF.map(f => `<div class="text-stark">[${escapeHtml(f.id)}] —${escapeHtml(f.predicate)}→ ${escapeHtml(f.object)}</div>`).join('');
  }
  if (inF.length) {
    html += `<div class="text-silver text-[10px] uppercase mt-2">Incoming (${inF.length})</div>`;
    html += inF.map(f => `<div class="text-stark">[${escapeHtml(f.id)}] ${escapeHtml(f.subject)} —${escapeHtml(f.predicate)}→</div>`).join('');
  }
  if (relR.length) {
    html += `<div class="text-silver text-[10px] uppercase mt-2">Related Rules (${relR.length})</div>`;
    html += relR.map(r => `<div class="text-silver">[${escapeHtml(r.id)}] IF ${escapeHtml(r.condition)} THEN ${escapeHtml(r.conclusion)}</div>`).join('');
  }
  html += `<div class="pt-2 mt-2 border-t border-hairline">
    <button id="insp-query-btn" class="btn-outline w-full py-1 px-2 rounded text-[10px] font-mono uppercase tracking-wider">Query This Entity →</button>
  </div>`;
  document.getElementById('insp-body').innerHTML = html;
  const queryBtn = document.getElementById('insp-query-btn');
  if (queryBtn) {
    queryBtn.addEventListener('click', () => askSuggested(`Tell me about ${entityId}`));
  }
  card.classList.remove('hidden');
}

function closeNodeInspector() {
  document.getElementById('node-inspector').classList.add('hidden');
}

function handleGraphSearchInput() {
  const input = document.getElementById('graph-search');
  const clearBtn = document.getElementById('graph-search-clear');
  const countEl = document.getElementById('graph-search-count');
  const raw = (input?.value || '').trim();

  if (clearBtn) clearBtn.classList.toggle('hidden', !raw);
  G.searchMatches.clear();

  if (!raw) {
    if (countEl) countEl.textContent = '';
    if (G.mode === '3d' && typeof Graph3D !== 'undefined') Graph3D.refreshHighlights();
    else renderSVG();
    return;
  }

  const terms = extractHighlightTerms(raw);
  G.nodes.forEach(n => {
    const low = n.id.toLowerCase();
    if (terms.every(t => low.includes(t.toLowerCase()))) {
      G.searchMatches.add(n.id);
    }
  });

  if (countEl) {
    const n = G.searchMatches.size;
    countEl.textContent = `${n} ${n === 1 ? 'node' : 'nodes'}`;
  }
  if (G.mode === '3d' && typeof Graph3D !== 'undefined') Graph3D.refreshHighlights();
  else renderSVG();
}

function clearGraphSearch() {
  const input = document.getElementById('graph-search');
  if (input) input.value = '';
  handleGraphSearchInput();
}

function focusFirstGraphMatch() {
  const firstId = Array.from(G.searchMatches)[0];
  if (!firstId) return;
  openNodeInspector(firstId);
  if (G.mode === '3d' && typeof Graph3D !== 'undefined') {
    Graph3D.focusNode(firstId);
    return;
  }
  const node = G.nodeMap[firstId];
  if (node) {
    const { w, h } = getSvgDimensions();
    G.tx = w / 2 - node.x * G.scale;
    G.ty = h / 2 - node.y * G.scale;
    G.userInteracted = true;
    applyViewportTransform();
  }
}

/* ============================================================================
   6. SYMBOLIC QUERY EXECUTION VIA PYTHON BACKEND
   ============================================================================ */
async function runQuery() {
  const q = document.getElementById('query-input').value.trim();
  const strat = document.getElementById('strategy-select').value;
  if (!q) return;

  const badge = document.getElementById('ans-badge');
  const ansText = document.getElementById('ans-text');
  const traceEl = document.getElementById('proof-trace');
  badge.textContent = 'INFERRING...';
  ansText.innerHTML = '<div class="w-full space-y-2 py-1"><div class="h-3 w-3/4 rounded bg-carbon skeleton-pulse"></div><div class="h-3 w-1/2 rounded bg-carbon skeleton-pulse"></div></div>';
  traceEl.innerHTML = '<div class="space-y-2 py-2"><div class="h-7 rounded bg-void border border-hairline skeleton-pulse"></div><div class="h-7 rounded bg-void border border-hairline skeleton-pulse"></div></div>';

  try {
    const res = await apiFetch('/api/query', {
      method: 'POST',
      body: JSON.stringify({ query: q, strategy: strat })
    });

    ansText.textContent = res.answer;
    ansText.classList.remove('ans-reveal');
    void ansText.offsetWidth;
    ansText.classList.add('ans-reveal');
    badge.textContent = res.proven ? '100% DETERMINISTIC • VERIFIED' : 'CLOSED-WORLD REJECTION';
    badge.className = res.proven
      ? 'font-mono text-[10px] px-2.5 py-1 rounded bg-stark text-void font-bold uppercase tracking-wider'
      : 'font-mono text-[10px] px-2.5 py-1 rounded border border-silver text-silver uppercase tracking-wider';

    document.getElementById('ans-strategy').textContent = res.strategy_used;
    document.getElementById('ans-citations').textContent = res.citations.length ? `[${res.citations.join(', ')}]` : 'None';
    document.getElementById('ans-depth').textContent = res.depth;
    document.getElementById('ans-latency').textContent = `${Number(res.latency_ms).toFixed(2)} ms`;

    traceEl.innerHTML = '';
    res.trace.forEach((step, idx) => {
      const div = document.createElement('div');
      div.className = 'trace-item bg-void border border-hairline rounded px-3 py-2 flex items-start gap-2.5';
      div.style.animationDelay = `${idx * 90}ms`;
      const stepNum = idx + 1 < 10 ? `0${idx + 1}` : `${idx + 1}`;
      div.innerHTML = `
        <span class="text-silver shrink-0">${stepNum}</span>
        <span class="px-1.5 py-0.5 rounded bg-carbon border border-hairline text-stark font-bold text-[10px] shrink-0">${escapeHtml(step.tag)}</span>
        <span class="text-stark/90">${escapeHtml(step.msg)}</span>
      `;
      traceEl.appendChild(div);
    });

    G.activeNodes = new Set(res.lit_nodes || []);
    G.activeEdges = new Set(res.lit_edges || []);
    if (G.mode === '3d' && typeof Graph3D !== 'undefined') {
      Graph3D.refreshHighlights();
      updateGraphHUD();
    } else {
      renderSVG();
    }
  } catch (err) {
    badge.textContent = 'BACKEND ERROR';
    badge.className = 'font-mono text-[10px] px-2.5 py-1 rounded border border-silver text-silver uppercase tracking-wider';
    ansText.textContent = `API error: ${err.message}`;
  }
}

/* ============================================================================
   7. FACTS TABLE & PRODUCTION RULES SEARCH + RENDERING
   ============================================================================ */
function extractHighlightTerms(rawQuery) {
  if (!rawQuery) return [];
  const terms = [];
  const regex = /"([^"]+)"|(\S+)/g;
  let match;
  while ((match = regex.exec(rawQuery)) !== null) {
    const token = (match[1] || match[2] || '').trim();
    if (!token || token.startsWith('-')) continue;
    const colonIdx = token.indexOf(':');
    if (colonIdx > 0 && colonIdx < token.length - 1) {
      const val = token.slice(colonIdx + 1).trim();
      if (val) terms.push(val);
    } else {
      terms.push(token);
    }
  }
  return Array.from(new Set(terms)).filter(t => t.length >= 2);
}

function highlightText(value, terms) {
  const raw = String(value);
  if (!terms || !terms.length) return escapeHtml(raw);
  const escapedPatterns = terms
    .slice()
    .sort((a, b) => b.length - a.length)
    .map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!escapedPatterns.length) return escapeHtml(raw);

  const re = new RegExp(`(${escapedPatterns.join('|')})`, 'gi');
  let out = '';
  let lastIdx = 0;
  let m;
  while ((m = re.exec(raw)) !== null) {
    out += escapeHtml(raw.slice(lastIdx, m.index));
    out += `<mark class="bg-stark text-void px-0.5 rounded-sm font-semibold">${escapeHtml(m[0])}</mark>`;
    lastIdx = re.lastIndex;
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  out += escapeHtml(raw.slice(lastIdx));
  return out;
}

function scheduleFactsFilter() {
  clearTimeout(factsFilterTimer);
  factsFilterTimer = setTimeout(() => renderFactsTable(), 110);
}

function clearFactsSearch() {
  const el = document.getElementById('facts-search');
  if (el) el.value = '';
  renderFactsTable();
}

async function renderFactsTable() {
  const filter = (document.getElementById('facts-search')?.value || '').trim();
  const clearBtn = document.getElementById('facts-search-clear');
  const countEl = document.getElementById('facts-search-count');
  if (clearBtn) clearBtn.classList.toggle('hidden', !filter);

  const seq = ++factsFilterSeq;
  let rows = KB.facts;
  if (filter) {
    try {
      rows = await apiFetch(`/api/kb/facts?q=${encodeURIComponent(filter)}`);
    } catch (_) {
      const terms = extractHighlightTerms(filter).map(t => t.toLowerCase());
      rows = KB.facts.filter(f => {
        const blob = `${f.id} ${f.subject} ${f.predicate} ${f.predicate.replace(/_/g, ' ')} ${f.object}`.toLowerCase();
        return terms.every(t => blob.includes(t));
      });
    }
  }

  if (seq !== factsFilterSeq) return;

  if (countEl) {
    countEl.textContent = filter ? `${rows.length} / ${KB.facts.length}` : `${KB.facts.length} total`;
  }

  const tbody = document.getElementById('facts-tbody');
  if (!rows.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="4" class="py-8 px-4 text-center font-mono text-xs text-silver">
          No facts match "${escapeHtml(filter)}". Try space-separated terms or qualifiers like pred:requires.
        </td>
      </tr>
    `;
    return;
  }

  const hlTerms = extractHighlightTerms(filter);
  tbody.innerHTML = rows.map(f => `
    <tr class="hover:bg-carbon transition">
      <td class="py-2 px-3 text-silver">${highlightText(f.id, hlTerms)}</td>
      <td class="py-2 px-3 text-stark font-medium">${highlightText(f.subject, hlTerms)}</td>
      <td class="py-2 px-3"><span class="px-1.5 py-0.5 rounded bg-carbon border border-hairline text-silver">${highlightText(f.predicate, hlTerms)}</span></td>
      <td class="py-2 px-3 text-stark">${highlightText(f.object, hlTerms)}</td>
    </tr>
  `).join('');
}

function scheduleRulesFilter() {
  clearTimeout(rulesFilterTimer);
  rulesFilterTimer = setTimeout(() => renderRulesList(), 110);
}

function clearRulesSearch() {
  const el = document.getElementById('rules-search');
  if (el) el.value = '';
  renderRulesList();
}

async function renderRulesList() {
  const el = document.getElementById('rules-list');
  const filter = (document.getElementById('rules-search')?.value || '').trim();
  const clearBtn = document.getElementById('rules-search-clear');
  const countEl = document.getElementById('rules-search-count');
  if (clearBtn) clearBtn.classList.toggle('hidden', !filter);

  const seq = ++rulesFilterSeq;
  let rules = KB.rules;
  if (filter) {
    try {
      rules = await apiFetch(`/api/kb/rules?q=${encodeURIComponent(filter)}`);
    } catch (_) {
      const terms = extractHighlightTerms(filter).map(t => t.toLowerCase());
      rules = KB.rules.filter(r => {
        const blob = `${r.id} ${r.condition} ${r.conclusion}`.toLowerCase();
        return terms.every(t => blob.includes(t));
      });
    }
  }

  if (seq !== rulesFilterSeq) return;

  if (countEl) {
    countEl.textContent = filter ? `${rules.length} / ${KB.rules.length}` : `${KB.rules.length} total`;
  }

  if (!KB.rules.length) {
    el.innerHTML = '<div class="font-mono text-xs text-silver p-6 border border-dashed border-hairline rounded text-center">No IF-THEN production rules found.</div>';
    return;
  }

  if (!rules.length) {
    el.innerHTML = `<div class="font-mono text-xs text-silver p-6 border border-dashed border-hairline rounded text-center">No rules match "${escapeHtml(filter)}".</div>`;
    return;
  }

  const hlTerms = extractHighlightTerms(filter);
  el.innerHTML = '';
  rules.forEach(r => {
    const card = document.createElement('div');
    card.className = 'bg-void border border-hairline rounded p-3.5 font-mono text-xs';
    card.innerHTML = `
      <div class="flex items-center justify-between mb-1.5 gap-2">
        <span class="px-1.5 py-0.5 rounded bg-stark text-void font-bold text-[10px]">${highlightText(r.id, hlTerms)}</span>
        <div class="flex items-center gap-2">
          <span class="text-[10px] text-silver">MODUS PONENS RULE</span>
          <button type="button" class="test-rule-btn btn-outline px-2 py-0.5 rounded text-[10px]">Test Rule →</button>
        </div>
      </div>
      <div class="text-silver"><span class="text-stark font-semibold">IF</span> ${highlightText(r.condition, hlTerms)}</div>
      <div class="text-stark mt-1"><span class="text-silver font-semibold">THEN</span> ${highlightText(r.conclusion, hlTerms)}</div>
    `;
    card.querySelector('.test-rule-btn').addEventListener('click', () => {
      askSuggested(`What happens if ${r.condition}?`);
    });
    el.appendChild(card);
  });
}

/* ============================================================================
   8. VIEW 2: HOW IT WORKS (6-STEP PIPELINE + LIVE MINI-SIMULATOR)
   ============================================================================ */
const PIPELINE_STEPS = [
  {
    title: 'Step 01 — Document & PDF Ingestion',
    desc: 'Reads raw text from .TXT files or extracts text across every page of uploaded .PDF documents via PDF.js, then sends the document stream to the Python FastAPI backend for sentence segmentation.',
    inEx: 'Uploaded "policy.pdf" (3 pages) → POST /api/kb/build',
    outEx: '["AID201A is a Core AI Course.", "IF Attendance < 75% THEN Detained."]',
    code: `@router.post("/api/kb/build", response_model=KBResponse)\ndef build_kb(payload: KBBuildRequest) -> KBResponse:\n    text = (\n        normalize_pdf_text(payload.text)\n        if payload.normalize_pdf else payload.text\n    )\n    lines = segment_text(text)\n    return kb_store.build_kb(text, source_name=payload.source_name)`
  },
  {
    title: 'Step 02 — Deterministic Symbolic Parsing',
    desc: 'Python backend applies ordered regular-expression grammatical templates (zero NLP/ML) to classify each sentence as either a Subject-Predicate-Object fact triple or an IF-THEN production rule.',
    inEx: '"Core AI Course requires Data Structures."',
    outEx: 'Fact [F4]: (Core AI Course, requires, Data Structures)',
    code: `for line in segment_text(raw_text):\n    clean_line = line.rstrip(".").strip()\n    if rule_match := RULE_PATTERN.match(clean_line):\n        rules.append(ProductionRule(id=f"R{r_id}", ...))\n        continue\n    for pattern, predicate in PREDICATE_PATTERNS:\n        if m := pattern.match(clean_line):\n            add_fact(m.group(1), predicate, m.group(2))\n            break`
  },
  {
    title: 'Step 03 — Knowledge Representation',
    desc: 'Indexes extracted facts in Python into a Directed Labeled Graph (adjacency list) for fast multi-hop traversal and stores conditional logic in a Horn-Clause Rule Base.',
    inEx: 'List[FactTriple] + List[ProductionRule]',
    outEx: 'Graph Adjacency Map + Force-Directed / Hierarchical SVG',
    code: `adj.setdefault(subj, []).append(\n    AdjacencyEdge(predicate=predicate, object=obj, factId=fact_id)\n)\nout_degree[subj] = out_degree.get(subj, 0) + 1\nin_degree[obj] = in_degree.get(obj, 0) + 1`
  },
  {
    title: 'Step 04 — Query Analysis & Entity Grounding',
    desc: 'Matches the user question sent to POST /api/query against formal query templates (Lookup, Inheritance, Forward Chaining, Profile) and resolves entity strings against known Knowledge Base nodes.',
    inEx: '"What does AID201A require?"',
    outEx: 'Goal: Traverse(Subject="AID201A", Pred="requires*", Inherit="is_a")',
    code: `normalized_q = query_text.strip().rstrip("?").strip()\nentity = SymbolicInferenceEngine.resolve_entity(kb, raw)\nif match := WHAT_DOES_PATTERN.match(normalized_q):\n    return self._dispatch_what_does(kb, normalized_q, t0, trace)`
  },
  {
    title: 'Step 05 — Symbolic Inference Engine',
    desc: 'Executes Breadth-First Search (BFS) in Python for shortest-path multi-hop chains, propagates properties across is_a taxonomic links, and fires Modus Ponens rules until fixpoint.',
    inEx: 'Goal + Knowledge Base (Graph + Rules)',
    outEx: 'Proven Targets + Exact Fact/Rule Citations [F3, F4, F5]',
    code: `queue = deque([(start, 0, [], False)])\nwhile queue:\n    node, depth, pending_inh, inh_flag = queue.popleft()\n    for edge in kb.adj.get(node, []):\n        if edge.predicate == target_pred:\n            collect_target(edge.object, pending_inh, fact)\n        elif edge.predicate == "is_a":\n            queue.append((edge.object, depth + 1, [*pending_inh, fact], True))`
  },
  {
    title: 'Step 06 — Grounded Answer & Closed-World Verification',
    desc: 'Synthesizes the proven logical conclusion using deterministic templates with citations. If no proof exists, explicitly rejects the query under the Closed-World Assumption (0% hallucination).',
    inEx: 'QueryResponse { proven, citations, depth }',
    outEx: '"AID201A requires: Data Structures, Programming Fundamentals." [F3, F4, F5]',
    code: `if proven:\n    return QueryResponse(\n        proven=True,\n        answer=f"{subj} {pred.replace('_', ' ')}: {', '.join(targets)}.",\n        citations=citations,\n    )\nreturn self._cwa_rejection(query_text, t0, trace)`
  }
];

function selectPipelineStep(idx) {
  document.querySelectorAll('.step-card').forEach((c, i) => c.classList.toggle('active', i === idx));
  const s = PIPELINE_STEPS[idx];
  document.getElementById('pdetail-title').textContent = s.title;
  document.getElementById('pdetail-desc').textContent = s.desc;
  document.getElementById('pdetail-in').textContent = s.inEx;
  document.getElementById('pdetail-out').textContent = s.outEx;
  document.getElementById('pdetail-code').textContent = s.code;
}

// Live Mini-Simulator ("Watch It Think")
const SIM_STEPS = [
  {
    label: 'STAGE 1 / 5 — RAW INPUT TEXT',
    title: 'Ingest Declarative Policy & Rule',
    html: `<div class="font-mono text-xs sm:text-sm space-y-2 text-silver">
      <div class="p-2.5 rounded bg-obsidian border border-hairline text-stark">"Alice is a Student."</div>
      <div class="p-2.5 rounded bg-obsidian border border-hairline text-stark">"Student requires 75% Attendance."</div>
      <div class="p-2.5 rounded bg-obsidian border border-hairline text-stark">"IF Attendance >= 75% THEN Eligible for Exam."</div>
    </div>`
  },
  {
    label: 'STAGE 2 / 5 — SYMBOLIC EXTRACTION',
    title: 'Parse into Formal Triples & Production Rule',
    html: `<div class="font-mono text-xs space-y-2">
      <div class="text-stark"><span class="px-1.5 py-0.5 rounded bg-stark text-void font-bold mr-2">F1</span> (Alice, is_a, Student)</div>
      <div class="text-stark"><span class="px-1.5 py-0.5 rounded bg-stark text-void font-bold mr-2">F2</span> (Student, requires, 75% Attendance)</div>
      <div class="text-silver"><span class="px-1.5 py-0.5 rounded border border-stark text-stark font-bold mr-2">R1</span> IF (Attendance >= 75%) THEN (Eligible for Exam)</div>
    </div>`
  },
  {
    label: 'STAGE 3 / 5 — KNOWLEDGE GRAPH CONSTRUCTION',
    title: 'Build Directed Semantic Network',
    html: `<svg viewBox="0 0 560 95" class="w-full max-w-xl mx-auto">
      <line x1="85" y1="48" x2="245" y2="48" stroke="#ffffff" stroke-width="2" />
      <line x1="315" y1="48" x2="465" y2="48" stroke="#ffffff" stroke-width="2" />
      <rect x="145" y="34" width="42" height="16" rx="8" fill="#0a0a0a" stroke="#ffffff" />
      <text x="166" y="45" text-anchor="middle" fill="#ffffff" font-size="9" font-family="JetBrains Mono">is_a</text>
      <rect x="360" y="34" width="60" height="16" rx="8" fill="#0a0a0a" stroke="#ffffff" />
      <text x="390" y="45" text-anchor="middle" fill="#ffffff" font-size="9" font-family="JetBrains Mono">requires</text>
      <circle cx="65" cy="48" r="18" fill="#ffffff" />
      <text x="65" y="52" text-anchor="middle" fill="#000000" font-size="10" font-weight="700">Alice</text>
      <circle cx="280" cy="48" r="22" fill="#0a0a0a" stroke="#ffffff" stroke-width="2" />
      <text x="280" y="52" text-anchor="middle" fill="#ffffff" font-size="10">Student</text>
      <circle cx="490" cy="48" r="22" fill="#ffffff" />
      <text x="490" y="52" text-anchor="middle" fill="#000000" font-size="9" font-weight="700">75% Att.</text>
    </svg>`
  },
  {
    label: 'STAGE 4 / 5 — INHERITANCE & MODUS PONENS',
    title: 'Query: "What does Alice require?"',
    html: `<div class="font-mono text-xs space-y-2 text-silver">
      <div>01 [INHERIT] Alice —[is_a]→ Student <span class="text-stark">[F1]</span></div>
      <div>02 [BFS HOP] Student —[requires]→ <span class="text-stark">75% Attendance [F2]</span></div>
      <div>03 [RULE R1] Satisfying 75% Attendance ⊢ <span class="text-stark">Eligible for Exam [R1]</span></div>
    </div>`
  },
  {
    label: 'STAGE 5 / 5 — VERIFIED GROUNDED ANSWER',
    title: 'Deterministic Output with 0% Hallucination',
    html: `<div class="space-y-3">
      <div class="inline-block font-mono text-[10px] px-2.5 py-1 rounded bg-stark text-void font-bold">100% DETERMINISTIC • VERIFIED</div>
      <div class="text-base sm:text-lg font-medium text-stark">"Alice requires 75% Attendance (inherited from Student), which qualifies for Exam Eligibility."</div>
      <div class="font-mono text-xs text-silver">Citations: <span class="text-stark">[F1, F2, R1]</span> · Depth: <span class="text-stark">2</span> · Strategy: <span class="text-stark">Taxonomic Inheritance + Modus Ponens</span></div>
    </div>`
  }
];

let simIdx = 0;
let simTimer = null;

function renderSimStep() {
  const s = SIM_STEPS[simIdx];
  document.getElementById('sim-stage').innerHTML = `
    <div class="trace-item">
      <div class="font-mono text-[10px] text-silver mb-1">${s.label}</div>
      <h3 class="font-display font-bold text-lg text-stark mb-4">${s.title}</h3>
      ${s.html}
    </div>
  `;
  for (let i = 0; i < 5; i++) {
    document.getElementById(`sim-bar-${i}`).className =
      `h-1.5 rounded transition-all ${i <= simIdx ? 'bg-stark' : 'bg-hairline'}`;
  }
}
function simNext() { simIdx = (simIdx + 1) % SIM_STEPS.length; renderSimStep(); }
function simPrev() { simIdx = (simIdx - 1 + SIM_STEPS.length) % SIM_STEPS.length; renderSimStep(); }
function simTogglePlay() {
  const btn = document.getElementById('sim-play-btn');
  if (simTimer) {
    clearInterval(simTimer); simTimer = null; btn.textContent = '▶ Auto-Play';
  } else {
    btn.textContent = '❚❚ Pause';
    simTimer = setInterval(simNext, 2300);
  }
}

/* ============================================================================
   9. VIEW 3: AUTOMATED EVALUATION BENCHMARK SUITE -> BACKEND API
   ============================================================================ */
async function runEvaluationBenchmark() {
  const btn = document.getElementById('eval-run-btn');
  btn.disabled = true;
  btn.textContent = 'Running...';

  const tbody = document.getElementById('eval-tbody');
  tbody.innerHTML = '';

  try {
    const report = await apiFetch('/api/evaluate', { method: 'POST' });
    const evalResults = report.results || [];
    const totalCases = evalResults.length;

    let passed = 0, tp = 0, fp = 0, fn = 0, totalLat = 0;
    const catStats = {};

    for (let i = 0; i < totalCases; i++) {
      const item = evalResults[i];
      totalLat += Number(item.latency_ms);

      if (item.passed) passed++;
      if (item.shouldProve && item.passed) tp++;
      else if (item.shouldProve && !item.passed) fn++;
      else if (!item.shouldProve && item.proven) fp++;

      if (!catStats[item.cat]) catStats[item.cat] = { pass: 0, total: 0 };
      catStats[item.cat].total++;
      if (item.passed) catStats[item.cat].pass++;

      const tr = document.createElement('tr');
      tr.className = 'trace-item hover:bg-carbon transition';
      tr.innerHTML = `
        <td class="py-3 px-4 text-silver">0${i + 1}</td>
        <td class="py-3 px-4 text-stark">${escapeHtml(item.q)}</td>
        <td class="py-3 px-4"><span class="px-1.5 py-0.5 rounded border border-hairline text-silver text-[10px]">${escapeHtml(item.cat)}</span></td>
        <td class="py-3 px-4 text-silver">${escapeHtml(item.exp)}</td>
        <td class="py-3 px-4 text-stark/90 max-w-xs truncate" title="${escapeHtml(item.actual_answer)}">${escapeHtml(item.actual_answer)}</td>
        <td class="py-3 px-4 text-silver">${Number(item.latency_ms).toFixed(2)} ms</td>
        <td class="py-3 px-4 text-right">
          <span class="px-2 py-0.5 rounded font-bold text-[10px] ${item.passed ? 'bg-stark text-void' : 'border border-silver text-silver'}">
            ${item.passed ? 'PASS' : 'FAIL'}
          </span>
        </td>
      `;
      tbody.appendChild(tr);

      const n = i + 1;
      const acc = Math.round((passed / n) * 100);
      const prec = (tp + fp) ? Math.round((tp / (tp + fp)) * 100) : 100;
      const rec = (tp + fn) ? Math.round((tp / (tp + fn)) * 100) : 100;
      const f1 = (prec + rec) ? ((2 * (prec / 100) * (rec / 100)) / ((prec / 100) + (rec / 100))).toFixed(2) : '0.00';
      const avgLat = (totalLat / n).toFixed(2);

      document.getElementById('eval-progress').textContent = `${n} / ${totalCases} Executed`;
      document.getElementById('kpi-acc').textContent = `${acc}%`;
      document.getElementById('bar-acc').style.width = `${acc}%`;
      document.getElementById('kpi-prec').textContent = `${prec}%`;
      document.getElementById('bar-prec').style.width = `${prec}%`;
      document.getElementById('kpi-rec').textContent = `${rec}%`;
      document.getElementById('bar-rec').style.width = `${rec}%`;
      document.getElementById('kpi-f1').textContent = f1;
      document.getElementById('bar-f1').style.width = `${parseFloat(f1) * 100}%`;
      document.getElementById('kpi-lat').textContent = `${avgLat} ms`;
      document.getElementById('bar-lat').style.width = `${Math.min(100, parseFloat(avgLat) * 25)}%`;

      document.getElementById('category-bars').innerHTML = Object.entries(catStats).map(([cat, st]) => {
        const pct = Math.round((st.pass / st.total) * 100);
        return `
          <div class="bg-void border border-hairline rounded p-3">
            <div class="flex justify-between text-[10px] mb-1.5">
              <span class="text-silver truncate">${escapeHtml(cat)}</span>
              <span class="text-stark font-bold">${pct}%</span>
            </div>
            <div class="w-full h-1.5 bg-carbon rounded overflow-hidden">
              <div class="h-full bg-stark transition-all duration-500" style="width:${pct}%"></div>
            </div>
          </div>
        `;
      }).join('');

      await new Promise(r => setTimeout(r, 160));
    }
  } catch (err) {
    document.getElementById('eval-progress').textContent = `Benchmark error: ${err.message}`;
  } finally {
    btn.disabled = false;
    btn.textContent = '↻ Re-Run Benchmark';
  }
}

/* ============================================================================
   10. NAVIGATION & TAB SWITCHING
   ============================================================================ */
function switchView(name) {
  document.querySelectorAll('.view-section').forEach(s => s.classList.remove('active'));
  document.getElementById(`view-${name}`).classList.add('active');
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
  document.getElementById(`nav-${name}`).classList.add('active');

  if (name === 'workspace') {
    setTimeout(() => {
      if (G.mode === '3d' && typeof Graph3D !== 'undefined') Graph3D.resize();
      else renderSVG();
    }, 60);
  }
}

function switchKBTab(tab) {
  document.querySelectorAll('.kbpanel').forEach(p => p.classList.add('hidden'));
  document.getElementById(`kbpanel-${tab}`).classList.remove('hidden');
  document.querySelectorAll('.kbtab-btn').forEach(b => {
    b.className = 'kbtab-btn px-3 py-1 rounded font-mono text-xs text-silver hover:text-stark transition';
  });
  document.getElementById(`kbtab-${tab}`).className =
    'kbtab-btn px-3 py-1 rounded font-mono text-xs bg-stark text-void font-semibold transition';

  if (tab === 'graph') {
    if (G.mode === '3d' && typeof Graph3D !== 'undefined') Graph3D.resize();
    else renderSVG();
  }
}

/* ============================================================================
   INITIALIZE ON WINDOW LOAD
   ============================================================================ */
window.onload = async function () {
  if (typeof BootLoader3D !== 'undefined') {
    BootLoader3D.init();
    BootLoader3D.setProgress(35, 'Connecting Symbolic Engine...');
    setTimeout(() => BootLoader3D.hide(), 2800);
  }

  selectPipelineStep(0);
  renderSimStep();
  setGraphMode(G.mode, false);

  if (typeof BootLoader3D !== 'undefined') {
    BootLoader3D.setProgress(68, 'Building 3D Knowledge Graph...');
  }
  await loadPreset('university');

  if (G.mode === '3d' && typeof Graph3D !== 'undefined') {
    Graph3D.resize();
  }

  if (typeof BootLoader3D !== 'undefined') {
    BootLoader3D.hide();
  }
};
