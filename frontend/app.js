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

// Graph Engine State
const G = {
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
  simRunning: false,
  simFrame: null,
  activeNodes: new Set(),
  activeEdges: new Set(),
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

  document.getElementById('hdr-facts').textContent = KB.facts.length;
  document.getElementById('hdr-rules').textContent = KB.rules.length;
  document.getElementById('hdr-entities').textContent = KB.entities.length;
  document.getElementById('count-facts').textContent = KB.facts.length;
  document.getElementById('count-rules').textContent = KB.rules.length;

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
async function buildKnowledgeBase() {
  const text = document.getElementById('doc-textarea').value;
  const feedbackEl = document.getElementById('parse-feedback');
  feedbackEl.textContent = 'Parsing via FastAPI backend...';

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
  }
}

async function loadPreset(key) {
  document.getElementById('upload-status-bar').classList.add('hidden');
  document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
  const activeBtn = document.getElementById(`preset-${key}`);
  if (activeBtn) activeBtn.classList.add('active');

  document.getElementById('parse-feedback').textContent = 'Loading preset from backend...';

  try {
    const data = await apiFetch(`/api/presets/${encodeURIComponent(key)}/load`, {
      method: 'POST'
    });
    applyKBResponse(data, true);
  } catch (err) {
    document.getElementById('parse-feedback').textContent = `Preset error: ${err.message}`;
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
function initGraphData(graphPayload) {
  const svg = document.getElementById('kg-svg');
  const rect = svg.getBoundingClientRect();
  const w = rect.width || 660;
  const h = rect.height || 400;

  G.activeNodes.clear();
  G.activeEdges.clear();
  G.activePathOrder = [];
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

  G.nodes = graphNodes.map((nodeMeta, i) => {
    const angle = (2 * Math.PI * i) / Math.max(1, graphNodes.length);
    const r = Math.min(w, h) * 0.32;
    return {
      id: nodeMeta.id,
      x: w / 2 + r * Math.cos(angle) + (Math.random() - 0.5) * 20,
      y: h / 2 + r * Math.sin(angle) + (Math.random() - 0.5) * 20,
      vx: 0,
      vy: 0,
      isRoot: Boolean(nodeMeta.isRoot)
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

  if (G.layout === 'force') {
    startForceSimulation();
  } else {
    applyStaticLayout(G.layout);
  }
}

function setGraphLayout(layout) {
  G.layout = layout;
  document.querySelectorAll('.layout-btn').forEach(b => b.classList.remove('active'));
  document.getElementById(`layout-${layout}`).classList.add('active');

  if (layout === 'force') {
    startForceSimulation();
  } else {
    stopForceSimulation();
    applyStaticLayout(layout);
  }
}

function applyStaticLayout(type) {
  const svg = document.getElementById('kg-svg');
  const rect = svg.getBoundingClientRect();
  const w = rect.width || 660;
  const h = rect.height || 400;

  if (type === 'circular') {
    const r = Math.min(w, h) * 0.37;
    G.nodes.forEach((n, i) => {
      const angle = (2 * Math.PI * i) / Math.max(1, G.nodes.length) - Math.PI / 2;
      n.x = w / 2 + r * Math.cos(angle);
      n.y = h / 2 + r * Math.sin(angle);
    });
  } else if (type === 'hierarchical') {
    const layers = {};
    const visited = new Set();
    const roots = G.nodes.filter(n => n.isRoot);
    const queue = (roots.length ? roots : G.nodes.slice(0, 1)).map(n => ({ id: n.id, depth: 0 }));

    while (queue.length > 0) {
      const { id, depth } = queue.shift();
      if (visited.has(id)) continue;
      visited.add(id);
      if (!layers[depth]) layers[depth] = [];
      layers[depth].push(id);

      G.edges.filter(e => e.source === id).forEach(e => {
        if (!visited.has(e.target)) queue.push({ id: e.target, depth: depth + 1 });
      });
    }
    G.nodes.forEach(n => {
      if (!visited.has(n.id)) {
        if (!layers[0]) layers[0] = [];
        layers[0].push(n.id);
      }
    });

    const depthKeys = Object.keys(layers).map(Number);
    const maxD = Math.max(1, depthKeys.length - 1);
    depthKeys.forEach(d => {
      const row = layers[d];
      const y = 65 + (d / Math.max(1, maxD)) * (h - 130);
      row.forEach((id, idx) => {
        const x = ((idx + 1) / (row.length + 1)) * (w - 80) + 40;
        if (G.nodeMap[id]) {
          G.nodeMap[id].x = x;
          G.nodeMap[id].y = y;
        }
      });
    });
  }
  renderSVG();
}

function stopForceSimulation() {
  G.simRunning = false;
  if (G.simFrame) cancelAnimationFrame(G.simFrame);
}

function rerunPhysics() {
  if (G.layout !== 'force') setGraphLayout('force');
  else startForceSimulation();
}

function startForceSimulation() {
  stopForceSimulation();
  G.simRunning = true;
  let ticks = 0;

  const svg = document.getElementById('kg-svg');
  const rect = svg.getBoundingClientRect();
  const cx = (rect.width || 660) / 2;
  const cy = (rect.height || 400) / 2;

  function step() {
    if (!G.simRunning) return;
    ticks++;

    for (let i = 0; i < G.nodes.length; i++) {
      for (let j = i + 1; j < G.nodes.length; j++) {
        const a = G.nodes[i], b = G.nodes[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 1;
        const force = 2600 / (dist * dist);
        const fx = (dx / dist) * force;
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
      const ideal = 125;
      const force = (dist - ideal) * 0.035;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      a.vx += fx; a.vy += fy;
      b.vx -= fx; b.vy -= fy;
    }

    for (const n of G.nodes) {
      if (G.dragNode === n) continue;
      n.vx += (cx - n.x) * 0.008;
      n.vy += (cy - n.y) * 0.008;
      n.vx *= 0.84;
      n.vy *= 0.84;
      n.x += n.vx;
      n.y += n.vy;
    }

    renderSVG();

    if (ticks < 160 || G.dragNode) {
      G.simFrame = requestAnimationFrame(step);
    } else {
      G.simRunning = false;
    }
  }
  step();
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
    <marker id="arr-dim" viewBox="0 0 10 10" refX="21" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
      <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="#525252" />
    </marker>
    <marker id="arr-lit" viewBox="0 0 10 10" refX="21" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="#ffffff" />
    </marker>
  `;
  svg.appendChild(defs);

  const vp = document.createElementNS(ns, 'g');
  vp.setAttribute('id', 'kg-viewport');
  vp.setAttribute('transform', `translate(${G.tx}, ${G.ty}) scale(${G.scale})`);
  svg.appendChild(vp);

  G.edges.forEach((e, idx) => {
    const a = G.nodeMap[e.source], b = G.nodeMap[e.target];
    if (!a || !b) return;

    const isLit = G.activeEdges.has(e.id);
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const dx = b.x - a.x, dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const offset = 18;
    const cx = mx - (dy / dist) * offset;
    const cy = my + (dx / dist) * offset;

    const pathId = `edge-path-${idx}`;
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('id', pathId);
    path.setAttribute('d', `M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}`);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', isLit ? '#ffffff' : '#333333');
    path.setAttribute('stroke-width', isLit ? '2.4' : '1.2');
    path.setAttribute('marker-end', isLit ? 'url(#arr-lit)' : 'url(#arr-dim)');
    if (isLit) path.setAttribute('class', 'graph-edge-active');
    vp.appendChild(path);

    if (isLit) {
      const particle = document.createElementNS(ns, 'circle');
      particle.setAttribute('r', '3.5');
      particle.setAttribute('fill', '#ffffff');
      particle.setAttribute('filter', 'url(#glow-white)');
      const anim = document.createElementNS(ns, 'animateMotion');
      anim.setAttribute('dur', '1.4s');
      anim.setAttribute('repeatCount', 'indefinite');
      const mpath = document.createElementNS(ns, 'mpath');
      mpath.setAttributeNS('http://www.w3.org/1999/xlink', 'href', `#${pathId}`);
      anim.appendChild(mpath);
      particle.appendChild(anim);
      vp.appendChild(particle);
    }

    if (G.showLabels) {
      const lx = (a.x + 2 * cx + b.x) / 4;
      const ly = (a.y + 2 * cy + b.y) / 4;
      const labelW = e.predicate.length * 5.6 + 10;

      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', lx - labelW / 2);
      rect.setAttribute('y', ly - 7);
      rect.setAttribute('width', labelW);
      rect.setAttribute('height', 14);
      rect.setAttribute('rx', 7);
      rect.setAttribute('fill', isLit ? '#ffffff' : '#0a0a0a');
      rect.setAttribute('stroke', isLit ? '#ffffff' : '#262626');
      rect.setAttribute('stroke-width', '0.9');
      vp.appendChild(rect);

      const txt = document.createElementNS(ns, 'text');
      txt.setAttribute('x', lx);
      txt.setAttribute('y', ly + 3);
      txt.setAttribute('text-anchor', 'middle');
      txt.setAttribute('fill', isLit ? '#000000' : '#a3a3a3');
      txt.setAttribute('font-size', '8.5');
      txt.setAttribute('font-family', 'JetBrains Mono, monospace');
      txt.setAttribute('font-weight', isLit ? '700' : '500');
      txt.textContent = e.predicate;
      vp.appendChild(txt);
    }
  });

  G.nodes.forEach(n => {
    const isLit = G.activeNodes.has(n.id);
    const g = document.createElementNS(ns, 'g');
    g.setAttribute('class', 'graph-node');
    g.setAttribute('transform', `translate(${n.x}, ${n.y})`);

    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('class', 'node-ring');
    circle.setAttribute('r', isLit ? '16' : (n.isRoot ? '15' : '12'));
    circle.setAttribute('fill', isLit ? '#ffffff' : '#0a0a0a');
    circle.setAttribute('stroke', isLit ? '#ffffff' : (n.isRoot ? '#ffffff' : '#737373'));
    circle.setAttribute('stroke-width', isLit || n.isRoot ? '2' : '1.3');
    if (isLit) circle.setAttribute('filter', 'url(#glow-white)');
    g.appendChild(circle);

    if (n.isRoot && !isLit) {
      const core = document.createElementNS(ns, 'circle');
      core.setAttribute('r', '4');
      core.setAttribute('fill', '#ffffff');
      g.appendChild(core);
    }

    const label = document.createElementNS(ns, 'text');
    label.setAttribute('y', isLit ? '28' : '25');
    label.setAttribute('text-anchor', 'middle');
    label.setAttribute('fill', isLit ? '#ffffff' : '#d4d4d4');
    label.setAttribute('font-size', isLit ? '11' : '10');
    label.setAttribute('font-family', 'Inter, sans-serif');
    label.setAttribute('font-weight', isLit ? '700' : '500');
    label.textContent = n.id.length > 20 ? n.id.slice(0, 18) + '…' : n.id;
    g.appendChild(label);

    g.addEventListener('mousedown', e => {
      e.stopPropagation();
      G.dragNode = n;
      openNodeInspector(n.id);
    });

    vp.appendChild(g);
  });
}

// Graph Pan, Zoom & Node Drag Listeners
const kgSvg = document.getElementById('kg-svg');
kgSvg.addEventListener('wheel', e => {
  e.preventDefault();
  zoomGraph(e.deltaY < 0 ? 1.1 : 0.9);
}, { passive: false });

kgSvg.addEventListener('mousedown', e => {
  G.panning = true;
  G.panStart = { x: e.clientX - G.tx, y: e.clientY - G.ty };
});

window.addEventListener('mousemove', e => {
  if (G.dragNode) {
    const rect = kgSvg.getBoundingClientRect();
    G.dragNode.x = (e.clientX - rect.left - G.tx) / G.scale;
    G.dragNode.y = (e.clientY - rect.top - G.ty) / G.scale;
    renderSVG();
  } else if (G.panning) {
    G.tx = e.clientX - G.panStart.x;
    G.ty = e.clientY - G.panStart.y;
    const vp = document.getElementById('kg-viewport');
    if (vp) vp.setAttribute('transform', `translate(${G.tx}, ${G.ty}) scale(${G.scale})`);
  }
});

window.addEventListener('mouseup', () => {
  G.panning = false;
  G.dragNode = null;
});

function zoomGraph(factor) {
  G.scale = Math.max(0.4, Math.min(2.6, G.scale * factor));
  const vp = document.getElementById('kg-viewport');
  if (vp) vp.setAttribute('transform', `translate(${G.tx}, ${G.ty}) scale(${G.scale})`);
}

function fitGraphToView() {
  G.scale = 1; G.tx = 0; G.ty = 0;
  const vp = document.getElementById('kg-viewport');
  if (vp) vp.setAttribute('transform', 'translate(0, 0) scale(1)');
}

function toggleEdgeLabels() {
  G.showLabels = !G.showLabels;
  document.getElementById('btn-toggle-labels').classList.toggle('active', G.showLabels);
  renderSVG();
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
  document.getElementById('insp-body').innerHTML = html || '<div class="text-silver">No connections.</div>';
  card.classList.remove('hidden');
}

function closeNodeInspector() {
  document.getElementById('node-inspector').classList.add('hidden');
}

/* ============================================================================
   6. SYMBOLIC QUERY EXECUTION VIA PYTHON BACKEND
   ============================================================================ */
async function runQuery() {
  const q = document.getElementById('query-input').value.trim();
  const strat = document.getElementById('strategy-select').value;
  if (!q) return;

  const badge = document.getElementById('ans-badge');
  badge.textContent = 'INFERRING...';

  try {
    const res = await apiFetch('/api/query', {
      method: 'POST',
      body: JSON.stringify({ query: q, strategy: strat })
    });

    document.getElementById('ans-text').textContent = res.answer;
    badge.textContent = res.proven ? '100% DETERMINISTIC • VERIFIED' : 'CLOSED-WORLD REJECTION';
    badge.className = res.proven
      ? 'font-mono text-[10px] px-2.5 py-1 rounded bg-stark text-void font-bold uppercase tracking-wider'
      : 'font-mono text-[10px] px-2.5 py-1 rounded border border-silver text-silver uppercase tracking-wider';

    document.getElementById('ans-strategy').textContent = res.strategy_used;
    document.getElementById('ans-citations').textContent = res.citations.length ? `[${res.citations.join(', ')}]` : 'None';
    document.getElementById('ans-depth').textContent = res.depth;
    document.getElementById('ans-latency').textContent = `${Number(res.latency_ms).toFixed(2)} ms`;

    const traceEl = document.getElementById('proof-trace');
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
    renderSVG();
  } catch (err) {
    badge.textContent = 'BACKEND ERROR';
    badge.className = 'font-mono text-[10px] px-2.5 py-1 rounded border border-silver text-silver uppercase tracking-wider';
    document.getElementById('ans-text').textContent = `API error: ${err.message}`;
  }
}

/* ============================================================================
   7. FACTS TABLE & PRODUCTION RULES RENDERING
   ============================================================================ */
async function renderFactsTable() {
  const filter = (document.getElementById('facts-search')?.value || '').trim();
  const seq = ++factsFilterSeq;

  let rows = KB.facts;
  if (filter) {
    try {
      rows = await apiFetch(`/api/kb/facts?q=${encodeURIComponent(filter)}`);
    } catch (_) {
      const lower = filter.toLowerCase();
      rows = KB.facts.filter(f =>
        f.id.toLowerCase().includes(lower) ||
        f.subject.toLowerCase().includes(lower) ||
        f.predicate.toLowerCase().includes(lower) ||
        f.object.toLowerCase().includes(lower)
      );
    }
  }

  if (seq !== factsFilterSeq) return;

  document.getElementById('facts-tbody').innerHTML = rows.map(f => `
    <tr class="hover:bg-carbon transition">
      <td class="py-2 px-3 text-silver">${escapeHtml(f.id)}</td>
      <td class="py-2 px-3 text-stark font-medium">${escapeHtml(f.subject)}</td>
      <td class="py-2 px-3"><span class="px-1.5 py-0.5 rounded bg-carbon border border-hairline text-silver">${escapeHtml(f.predicate)}</span></td>
      <td class="py-2 px-3 text-stark">${escapeHtml(f.object)}</td>
    </tr>
  `).join('');
}

function renderRulesList() {
  const el = document.getElementById('rules-list');
  if (!KB.rules.length) {
    el.innerHTML = '<div class="font-mono text-xs text-silver p-6 border border-dashed border-hairline rounded text-center">No IF-THEN production rules found.</div>';
    return;
  }
  el.innerHTML = KB.rules.map(r => `
    <div class="bg-void border border-hairline rounded p-3.5 font-mono text-xs">
      <div class="flex items-center justify-between mb-1.5">
        <span class="px-1.5 py-0.5 rounded bg-stark text-void font-bold text-[10px]">${escapeHtml(r.id)}</span>
        <span class="text-[10px] text-silver">MODUS PONENS RULE</span>
      </div>
      <div class="text-silver"><span class="text-stark font-semibold">IF</span> ${escapeHtml(r.condition)}</div>
      <div class="text-stark mt-1"><span class="text-silver font-semibold">THEN</span> ${escapeHtml(r.conclusion)}</div>
    </div>
  `).join('');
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
    setTimeout(() => renderSVG(), 60);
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

  if (tab === 'graph') renderSVG();
}

/* ============================================================================
   INITIALIZE ON WINDOW LOAD
   ============================================================================ */
window.onload = function () {
  loadPreset('university');
  selectPipelineStep(0);
  renderSimStep();
};
