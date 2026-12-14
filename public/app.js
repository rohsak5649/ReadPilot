import { validateReportPayload as isValidReport } from '/report.js';
import { runDemo } from '/src/scenario.js';

const $ = (id) => document.getElementById(id);
const state = {
  reports: [],
  activeIndex: -1,
  demoEvents: [],
  demoTotal: 0,
  section: 'overview',
};

const SECTION_META = {
  overview: ['Overview', 'Firestore reads and cache activity'],
  projects: ['Projects', 'Manage local imported and live telemetry reports'],
  analytics: ['Read Analytics', 'Feature-level SDK activity and latency'],
  inspector: ['Query Inspector', 'Per-query execution, cache hits, and invalidations'],
  cache: ['Cache Management', 'L1 memory cache metadata and freshness'],
  listeners: ['Listener Monitor', 'Active source subscriptions and ref counts'],
  recommendations: ['Optimization Recommendations', 'Evidence-backed optimization suggestions'],
  comparison: ['Before vs After Comparison', 'Interactive offline simulation (Demo)'],
  budgets: ['Read Budgets', 'Feature, query, and session read limits for CI'],
  cost: ['Cost Estimator', 'Configurable Firestore pricing calculator (Estimates)'],
  benchmarks: ['Performance Benchmarks', 'Reproducible Scenarios A–O executed locally'],
  integration: ['SDK Integration', 'Quick-start code and configuration'],
  reports: ['Reports', 'Import and export ReadPilot JSON reports'],
  settings: ['Settings', 'Theme and local live telemetry configuration'],
};

function esc(str) {
  return String(str ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[c],
  );
}

function showError(msg) {
  const el = $('banner-error');
  if (!msg) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.hidden = false;
}

function setSection(name) {
  if (!SECTION_META[name]) return;
  state.section = name;
  document.querySelectorAll('.view').forEach((v) => {
    v.hidden = v.id !== `view-${name}`;
  });
  document
    .querySelectorAll('.nav-item')
    .forEach((b) => b.classList.toggle('active', b.dataset.section === name));
  document.querySelectorAll('.nav-item').forEach((b) => {
    if (b.dataset.section === name) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  const [title, sub] = SECTION_META[name];
  $('page-title').textContent = title;
  $('page-subtitle').textContent = sub;
  $('sidebar').classList.remove('open');
  if (name === 'comparison') {
    if (!state.demoTotal) runSimulation(40);
    else drawDemoChart();
  }
}

// Theme management
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('readpilot:theme', theme);
  $('theme-toggle').textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
}
applyTheme(localStorage.getItem('readpilot:theme') || 'light');

function toggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  applyTheme(next);
}

// Report ingestion & validation
function addReport(report, source = 'imported') {
  if (!isValidReport(report) || new TextEncoder().encode(JSON.stringify(report)).length > 262144) {
    showError('Invalid report JSON. Expected schema "readpilot/1" from pilot.report().');
    return false;
  }
  showError('');
  if (state.reports.length >= 25) state.reports.shift();
  state.reports.push({ ...report, _source: source });
  state.activeIndex = state.reports.length - 1;
  syncSelector();
  renderAllViews();
  return true;
}

function activeReport() {
  return state.activeIndex >= 0 ? state.reports[state.activeIndex] : null;
}

function syncSelector() {
  const sel = $('report-selector');
  sel.innerHTML = '';
  state.reports.forEach((r, idx) => {
    sel.add(new Option(`${r.project} · ${r.mode} (#${idx + 1})`, String(idx)));
  });
  sel.hidden = state.reports.length === 0;
  if (state.activeIndex >= 0) sel.value = String(state.activeIndex);
}

function kpiCard(label, value, note) {
  return `<article class="kpi"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${esc(value)}</div><div class="kpi-note">${esc(note)}</div></article>`;
}

function renderAllViews() {
  const r = activeReport();
  $('btn-export-report').disabled = !r;
  $('btn-clear-reports').disabled = !r;
  $('welcome').hidden = !!r;
  $('mix').hidden = !r;
  if (r) {
    const values = [
      ['Source calls', r.totals?.loaderExecutions],
      ['Memory', r.totals?.l1Hits],
      ['Persistent', r.totals?.l2Hits],
      ['Server', r.totals?.l3Hits],
      ['Joined', r.totals?.sharedPending],
    ];
    const max = Math.max(1, ...values.map(([, n]) => n ?? 0));
    $('mix').innerHTML =
      '<div class="card-head"><h2>Request sources</h2><span class="pill">' +
      esc(r.project) +
      '</span></div>' +
      values
        .map(
          ([label, n]) =>
            '<div class="bar"><span>' +
            label +
            '</span><progress max="' +
            max +
            '" value="' +
            (n ?? 0) +
            '"></progress><b>' +
            (n ?? '—') +
            '</b></div>',
        )
        .join('');
  }
  renderProjects();
  renderOverview(r);
  renderAnalytics(r);
  renderInspector(r);
  renderCache(r);
  renderListeners(r);
  renderRecommendations(r);
  renderBudgets(r);
  renderReportPreview(r);
}

function sumField(features, key) {
  return (features || []).reduce((n, f) => n + (Number(f[key]) || 0), 0);
}

function renderOverview(r) {
  $('overview-kpis').hidden = !r;
  if (!r) {
    $('overview-kpis').innerHTML = [
      kpiCard('Application Requests', '—', 'Import a report to begin'),
      kpiCard('Loader Executions', '—', 'Actual SDK reads'),
      kpiCard('Docs Returned', '—', 'Measured SDK output'),
      kpiCard('Cache Hit Ratio', '—', 'L1/L2/L3 reuse'),
      kpiCard('Est. Reduction', '—', 'Estimated avoided docs'),
      kpiCard('Active Listeners', '—', '0 subscribers'),
    ].join('');
    $('overview-source-label').textContent = 'No report loaded';
    $('overview-breakdown').innerHTML =
      '<p class="empty-state">Import a ReadPilot JSON report, connect live localhost telemetry, or load a Demo sample in Projects.</p>';
    $('overview-recs').innerHTML = '<p class="empty-state">No recommendations yet.</p>';
    return;
  }

  const reqs = r.totals?.applicationRequests ?? r.totals?.requests ?? sumField(r.features, 'requests');
  const calls = r.totals?.loaderExecutions ?? sumField(r.features, 'calls');
  const docs = r.totals?.documentsReturned ?? sumField(r.features, 'documents');
  const reused = r.totals?.documentsReused ?? sumField(r.features, 'reused');
  const hitRatio = r.totals?.cacheHitRatio ?? '—';
  const shared = r.totals?.sharedPending ?? '—';
  const estPct = docs + reused ? +((100 * reused) / (docs + reused)).toFixed(1) : '—';
  const avgMs = r.totals?.latency?.avgMs ?? '—';

  $('overview-source-label').textContent =
    `${r.mode.toUpperCase()} · ${r._source === 'demo' ? 'Simulated' : r._source === 'imported' ? 'Imported · read-only' : stream ? 'Telemetry snapshot' : 'Disconnected · historical'}`;
  $('overview-kpis').innerHTML = [
    kpiCard('Application Requests', reqs, `${shared} duplicate pending prevented`),
    kpiCard('Loader Executions', calls, `${r.totals?.failures ?? 0} errors`),
    kpiCard('Documents Returned', docs, `${reused} docs reused (est.)`),
    kpiCard('Cache Hit Ratio', `${hitRatio}%`, `Avg latency ${avgMs} ms`),
    kpiCard('Est. Doc Reduction', `${estPct}%`, 'SDK estimate (not billing)'),
    kpiCard('Active Listeners', r.listeners, `${r.subscribers} logical subscribers`),
  ].join('');

  $('overview-breakdown').innerHTML = `
    <div class="table-wrap"><table>
      <tbody>
        <tr><td>Project</td><td><strong>${esc(r.project)}</strong></td></tr>
        <tr><td>Mode</td><td><code>${esc(r.mode)}</code> ${r.bypass ? '<span class="pill pill-over">BYPASS ON</span>' : ''}</td></tr>
        <tr><td>L1 / L2 / L3 Cache Hits</td><td>${r.totals?.l1Hits ?? '—'} / ${r.totals?.l2Hits ?? '—'} / ${r.totals?.l3Hits ?? '—'}</td></tr>
        <tr><td>SDK Offline Cache Hits</td><td>${r.totals?.sdkCacheResponses ?? sumField(r.features, 'sdkCached')}</td></tr>
        <tr><td>Targeted Patches / Invalidations</td><td>${r.totals?.targetedPatches ?? 0} / ${r.totals?.invalidations ?? 0}</td></tr>
        <tr><td>Server-confirmed / document misses</td><td>${r.totals?.serverConfirmed ?? '—'} / ${r.totals?.documentMisses ?? '—'}</td></tr>
        <tr><td>Aborted / timed out</td><td>${r.totals?.aborted ?? '—'} / ${r.totals?.timeouts ?? '—'}</td></tr>
        <tr><td>Background refreshes / writes</td><td>${r.totals?.backgroundRefreshes ?? '—'} / ${r.totals?.committedMutations ?? '—'}</td></tr>
        <tr><td>Verified cloud usage</td><td>Unavailable</td></tr>
        <tr><td>Generated At</td><td>${new Date(r.generatedAt).toLocaleString()}</td></tr>
      </tbody>
    </table></div>`;

  const recs = r.recommendations || [];
  $('overview-recs').innerHTML = recs.length
    ? recs
        .slice(0, 3)
        .map(
          (rec) =>
            `<div class="rec-card"><h3>${esc(rec.category)} <span class="pill">${esc(rec.confidence)}</span></h3><p class="rec-meta">${esc(rec.observedBehavior)}</p></div>`,
        )
        .join('')
    : '<p class="empty-state">No high-priority optimization findings in this report.</p>';
}

function renderProjects() {
  const tbody = $('projects-table');
  if (!state.reports.length) {
    tbody.innerHTML =
      '<tr><td colspan="9" class="empty-cell">No reports loaded yet. Import JSON or click "Load sample report (Demo)".</td></tr>';
    return;
  }
  tbody.innerHTML = state.reports
    .map(
      (r, i) => `
    <tr>
      <td><strong>${esc(r.project)}</strong> ${r._source === 'demo' ? '<span class="pill pill-demo">Demo</span>' : ''}</td>
      <td><code>${esc(r.mode)}</code></td>
      <td>${r.totals?.requests ?? sumField(r.features, 'requests')}</td>
      <td>${r.totals?.loaderExecutions ?? sumField(r.features, 'calls')}</td>
      <td>${r.totals?.documentsReturned ?? sumField(r.features, 'documents')}</td>
      <td>${r.totals?.documentsReused ?? sumField(r.features, 'reused')}</td>
      <td>${r.listeners} (${r.subscribers})</td>
      <td>${new Date(r.generatedAt).toLocaleTimeString()}</td>
      <td><button class="btn-secondary" data-select-report="${i}">${i === state.activeIndex ? 'Active' : 'Inspect'}</button></td>
    </tr>`,
    )
    .join('');
}

function renderAnalytics(r) {
  const kpis = $('analytics-kpis');
  const tbody = $('analytics-features');
  if (!r) {
    kpis.innerHTML = '';
    tbody.innerHTML = '<tr><td colspan="10" class="empty-cell">No report loaded.</td></tr>';
    return;
  }
  const lat = r.totals?.latency ?? {};
  kpis.innerHTML = [
    kpiCard('Avg Latency', `${lat.avgMs ?? '—'} ms`, `p50: ${lat.p50Ms ?? '—'} ms`),
    kpiCard(
      'p95 / p99 Latency',
      `${lat.p95Ms ?? '—'} / ${lat.p99Ms ?? '—'} ms`,
      `${lat.samples ?? 0} samples`,
    ),
    kpiCard('Empty Queries', r.totals?.emptyQueries ?? 0, 'SDK results with zero documents'),
    kpiCard(
      'Unmeasured Ops',
      r.totals?.unmeasured ?? sumField(r.features, 'unmeasured'),
      'Missing snapshot.size',
    ),
  ].join('');

  const rows = [...(r.features || [])].sort((a, b) => b.documents - a.documents);
  tbody.innerHTML = rows.length
    ? rows
        .map(
          (f) => `
    <tr>
      <td><strong>${esc(f.feature)}</strong></td>
      <td>${f.requests}</td>
      <td>${f.calls}</td>
      <td>${f.documents}</td>
      <td>${f.reused}</td>
      <td>${f.overlaps}</td>
      <td>${f.sdkCached ?? 0}</td>
      <td>${f.emptyQueries ?? 0}</td>
      <td>${f.failures}</td>
      <td>${f.latency?.avgMs ?? 0} ms</td>
    </tr>`,
        )
        .join('')
    : '<tr><td colspan="10" class="empty-cell">No feature data recorded.</td></tr>';
}

function renderInspector(r) {
  const tbody = $('inspector-table');
  const filter = ($('query-search').value || '').toLowerCase().trim();
  const queries = (r?.queries || []).filter(
    (q) =>
      !filter ||
      q.query.toLowerCase().includes(filter) ||
      (q.features || []).join(' ').toLowerCase().includes(filter),
  );
  if (!queries.length) {
    tbody.innerHTML =
      '<tr><td colspan="10" class="empty-cell">No query-level metrics available.</td></tr>';
    return;
  }
  tbody.innerHTML = queries
    .map(
      (q) => `
    <tr>
      <td><code>${esc(q.query)}</code></td>
      <td>${esc((q.features || []).join(', '))}</td>
      <td><span class="pill">${esc(q.dataScope || 'user-scoped')}</span></td>
      <td>${q.requests}</td>
      <td>${q.calls}</td>
      <td>${q.documents}</td>
      <td>${q.l1Hits ?? 0} / ${q.l2Hits ?? 0} / ${q.l3Hits ?? 0}</td>
      <td>${q.overlaps}</td>
      <td>${q.latency?.avgMs ?? 0} / ${q.latency?.p95Ms ?? 0} ms</td>
      <td>${q.invalidations ?? 0}</td>
    </tr>`,
    )
    .join('');
}

function renderCache(r) {
  const c = r?.cache;
  if (!c) {
    $('cache-kpis').innerHTML = '';
    $('cache-table').innerHTML =
      '<tr><td colspan="8" class="empty-cell">No cache telemetry in this report.</td></tr>';
    return;
  }
  $('cache-kpis').innerHTML = [
    kpiCard('Entries', `${c.entries} / ${c.maxEntries}`, `Version ${c.version}`),
    kpiCard(
      'Est. Memory',
      `${(c.bytes / 1024).toFixed(1)} KB`,
      `Cap ${(c.maxBytes / 1024 / 1024).toFixed(1)} MB`,
    ),
    kpiCard(
      'Hits / Misses',
      `${c.stats?.hits ?? 0} / ${c.stats?.misses ?? 0}`,
      `${c.stats?.staleHits ?? 0} stale hits`,
    ),
    kpiCard(
      'Evictions / Invalidations',
      `${c.stats?.evictions ?? 0} / ${c.stats?.invalidations ?? 0}`,
      `${c.stats?.expirations ?? 0} expired`,
    ),
  ].join('');
  const items = c.items || [];
  $('cache-table').innerHTML = items.length
    ? items
        .map(
          (item) => `
    <tr>
      <td><code>${esc(item.label)}</code></td>
      <td><span class="pill">${esc(item.dataScope)}</span></td>
      <td>${item.docCount ?? '—'}</td>
      <td>${item.hits}</td>
      <td>${Math.round(item.ageMs / 1000)}s</td>
      <td>${Math.round(item.ttlMs / 1000)}s</td>
      <td>${(item.bytes / 1024).toFixed(1)} KB</td>
      <td>${esc((item.tags || []).join(', ') || '—')}</td>
    </tr>`,
        )
        .join('')
    : '<tr><td colspan="8" class="empty-cell">Cache is currently empty.</td></tr>';
}

function renderListeners(r) {
  const info = r?.listenerDetails;
  if (!info) {
    $('listener-kpis').innerHTML = '';
    $('listeners-table').innerHTML =
      '<tr><td colspan="7" class="empty-cell">No listener telemetry in this report.</td></tr>';
    return;
  }
  $('listener-kpis').innerHTML = [
    kpiCard(
      'Active Source Listeners',
      info.activeListeners,
      `${info.activeSubscribers} logical subscribers`,
    ),
    kpiCard(
      'Physical Registrations',
      info.stats?.physicalRegistrations ?? 0,
      `${info.stats?.duplicatesAvoided ?? 0} duplicates avoided`,
    ),
    kpiCard(
      'Updates Received',
      info.stats?.updatesReceived ?? 0,
      `+${info.stats?.docsAdded ?? 0} / ~${info.stats?.docsModified ?? 0} / -${info.stats?.docsRemoved ?? 0}`,
    ),
    kpiCard(
      'Reconnections / Errors',
      `${info.stats?.reconnections ?? 0} / ${info.stats?.errors ?? 0}`,
      'Observable lifecycle events',
    ),
  ].join('');
  const streams = info.streams || [];
  $('listeners-table').innerHTML = streams.length
    ? streams
        .map(
          (s) => `
    <tr>
      <td><code>${esc(s.label)}</code></td>
      <td><span class="pill">${esc(s.dataScope)}</span></td>
      <td>${s.shared ? 'Yes' : 'No'}</td>
      <td>${s.subscribers}</td>
      <td>${s.updates}</td>
      <td>${(s.lifetimeMs / 1000).toFixed(1)}s</td>
      <td>${s.paused ? 'Paused' : s.gracePending ? 'Grace period' : 'Active'}</td>
    </tr>`,
        )
        .join('')
    : '<tr><td colspan="7" class="empty-cell">No active listeners at report capture time.</td></tr>';
}

function renderRecommendations(r) {
  const recs = [...(r?.recommendations || [])];
  for (const w of r?.shadow?.policies ?? [])
    recs.push({
      category:
        w.windowMs === 'session'
          ? 'Session cache'
          : w.windowMs === 0
            ? 'Single flight'
            : 'TTL ' + w.windowMs / 1000 + 's',
      feature: 'Shadow analysis',
      confidence: 'Exploratory',
      observedBehavior: 'Simulation on registered reads',
      estimatedImpact:
        w.estimatedReuse +
        ' possible reuses · ' +
        w.estimatedDocuments +
        ' documents · ' +
        w.estimatedRefreshes +
        ' expiry refreshes',
      recommendedSolution: 'Review permissions and invalidation coverage before enabling this policy.',
      tradeOffs: 'Only observed writes are modeled',
      freshnessRisk: 'Changes can remain invisible until invalidation or expiry',
      implementationExample:
        w.windowMs === 'session'
          ? 'Requires explicit session invalidation'
          : JSON.stringify(w.windowMs ? { cache: true, ttlMs: w.windowMs } : { dedupe: true }),
    });
  $('recs-count').textContent = `${recs.length} finding${recs.length === 1 ? '' : 's'}`;
  const container = $('recommendations-list');
  if (!recs.length) {
    container.innerHTML =
      '<p class="empty-state">No optimization recommendations in the active report.</p>';
    return;
  }
  container.innerHTML = recs
    .map(
      (rec) => `
    <article class="rec-card">
      <h3>${esc(rec.category)} <span class="pill">${esc(rec.feature)}</span> <span class="pill">${esc(rec.confidence)} confidence</span></h3>
      <p class="rec-meta"><strong>Observed:</strong> ${esc(rec.observedBehavior)}</p>
      <p class="rec-meta"><strong>Estimated Impact:</strong> ${esc(rec.estimatedImpact)}</p>
      <p class="rec-meta"><strong>Recommended Solution:</strong> ${esc(rec.recommendedSolution)}</p>
      <p class="rec-meta"><strong>Trade-offs:</strong> ${esc(rec.tradeOffs)} · <strong>Freshness risk:</strong> ${esc(rec.freshnessRisk)}</p>
      <pre>${esc(rec.implementationExample)}</pre>
    </article>`,
    )
    .join('');
}

function renderBudgets(r) {
  const tbody = $('budgets-table');
  const pill = $('budget-status-pill');
  if (!r) {
    pill.textContent = 'No report loaded';
    tbody.innerHTML =
      '<tr><td colspan="5" class="empty-cell">Load a report to inspect read budgets.</td></tr>';
    return;
  }
  const features = (r.features || []).filter((f) => f.budget !== null && f.budget !== undefined);
  for (const row of r.budgets?.limits ?? [])
    if (
      row.scope !== 'feature' &&
      Number.isSafeInteger(row.budget) &&
      Number.isSafeInteger(row.documents)
    )
      features.push({
        feature: row.scope + ' · ' + row.name,
        documents: row.documents,
        budget: row.budget,
      });
  const passed = r.budgets ? r.budgets.passed : features.every((f) => f.documents <= f.budget);
  pill.textContent = features.length
    ? passed
      ? 'All budgets passed'
      : 'Budget exceeded'
    : 'No budgets configured';
  pill.className = `pill ${features.length ? (passed ? 'pill-ok' : 'pill-over') : ''}`;
  tbody.innerHTML = features.length
    ? features
        .map((f) => {
          const pct =
            f.budget > 0 ? Math.round((f.documents / f.budget) * 100) : f.documents > 0 ? 100 : 0;
          const over = f.documents > f.budget;
          return `<tr>
      <td><strong>${esc(f.feature)}</strong></td>
      <td>${f.documents}</td>
      <td>${f.budget}</td>
      <td>${pct}%</td>
      <td><span class="pill ${over ? 'pill-over' : 'pill-ok'}">${over ? `Exceeded (+${f.documents - f.budget})` : 'Within budget'}</span></td>
    </tr>`;
        })
        .join('')
    : '<tr><td colspan="5" class="empty-cell">No feature budgets configured in this report.</td></tr>';
}

function renderReportPreview(r) {
  $('report-preview').textContent = r ? JSON.stringify(r, null, 2) : 'No report selected.';
}

// Offline Demo Simulation (Section 08)
function drawDemoChart() {
  const box = $('demo-chart');
  const width = Math.max(140, box.clientWidth - 16);
  const events = state.demoEvents;
  const total = Math.max(1, state.demoTotal);
  const x = (i) => 42 + ((width - 60) * i) / total;
  const max = Math.max(100, ...events.map((e) => e.before)) * total;
  const y = (v) => 180 - (v / max) * 160;
  let svg = '';
  for (let i = 0; i <= 4; i++) {
    const val = (max * i) / 4;
    svg += `<text x="36" y="${y(val) + 4}" text-anchor="end">${val}</text><path d="M42 ${y(val)}H${width - 14}" stroke="currentColor" stroke-opacity="0.15" stroke-dasharray="4 4"/>`;
  }
  for (const field of ['before', 'after']) {
    const color = field === 'before' ? '#94a3b8' : '#4f46e5';
    let sum = 0;
    const pts = events.map((e, i) => [x(i + 1), y((sum += e[field]))]);
    const path = `M42 180${pts.map(([a, b]) => `L${a} ${b}`).join('')}`;
    svg += `<path d="${path}" stroke="${color}" stroke-width="2.5" fill="none" ${field === 'before' ? 'stroke-dasharray="6 4"' : ''}/>`;
  }
  for (const n of [0, total])
    svg += '<text x="' + x(n) + '" y="198" text-anchor="middle">' + n + '</text>';
  box.innerHTML = `<svg width="100%" height="200" fill="currentColor" font-size="11">${svg}</svg>`;
}

function renderDemoLog() {
  const filter = $('demo-filter').value;
  $('demo-events').innerHTML =
    state.demoEvents
      .map((e, i) =>
        filter && filter !== e.source
          ? ''
          : `<tr><td>${i + 1}</td><td><code>${esc(e.key)}</code></td><td><span class="pill">${esc(e.source)}</span></td><td>${e.after}</td><td>${e.before - e.after}</td><td>${e.duration.toFixed(1)} ms</td></tr>`,
      )
      .join('') || '<tr><td colspan="6" class="empty-cell">No matching events</td></tr>';
}

async function runSimulation(delay = 80) {
  state.demoTotal = Number($('demo-count').value);
  $('demo-count').disabled = $('demo-run').disabled = true;
  try {
    const update = ({ before, after, events }) => {
      state.demoEvents = events;
      $('demo-kpis').innerHTML = [
        kpiCard('Baseline Reads', before.documents, `${before.calls} calls (Demo)`),
        kpiCard(
          'Optimized Reads',
          after.documents,
          `${after.calls} call · ${after.joined} shared · ${after.hits} hits`,
        ),
        kpiCard('Docs Avoided', after.documentsSaved, `${after.requests} total requests`),
        kpiCard('Simulated Reduction', `${after.reduction.toFixed(1)}%`, 'Demo / Simulation'),
      ].join('');
      $('demo-comparison').innerHTML = [
        ['Database Calls', before.calls, after.calls],
        ['Documents Fetched', before.documents, after.documents],
        ['Documents Avoided', 0, after.documentsSaved],
        ['Reduction %', '0%', `${after.reduction.toFixed(1)}%`],
      ]
        .map(([m, b, a]) => `<tr><td>${m}</td><td>${b}</td><td><strong>${a}</strong></td></tr>`)
        .join('');
      drawDemoChart();
      renderDemoLog();
    };
    update(await runDemo({ requests: state.demoTotal, delay, onUpdate: update }));
  } finally {
    $('demo-count').disabled = $('demo-run').disabled = false;
  }
}

// Cost Estimator (Section 10)
function updateCostEstimator() {
  const currency = $('cost-currency').value;
  const sym = { USD: '$', EUR: '€', INR: '₹' }[currency] || '$';
  const readPrice = Math.max(0, Number($('cost-read-price').value) || 0);
  const writePrice = Math.max(0, Number($('cost-write-price').value) || 0);
  const storagePrice = Math.max(0, Number($('cost-storage-price').value) || 0);
  const baseReads = Math.max(0, Number($('cost-baseline-reads').value) || 0);
  const pct = Math.min(99.9, Math.max(-100, Number($('cost-reduction-pct').value) || 0));
  const extraWrites = Math.max(0, Number($('cost-extra-writes').value) || 0);
  const storageGb = Math.max(0, Number($('cost-storage-gb').value) || 0);

  const optReads = Math.max(0, Math.round(baseReads * (1 - pct / 100)));
  const baseReadCost = (baseReads / 100000) * readPrice;
  const optReadCost = (optReads / 100000) * readPrice;
  const writeOverhead = (extraWrites / 100000) * writePrice;
  const storageCost = storageGb * storagePrice;
  const baseTotal = baseReadCost;
  const optTotal = optReadCost + writeOverhead + storageCost;
  const netSavings = baseTotal - optTotal;

  $('cost-results').innerHTML = [
    kpiCard(
      'Baseline Read Cost',
      `${sym}${baseReadCost.toFixed(2)}`,
      `${baseReads.toLocaleString()} reads/mo`,
    ),
    kpiCard(
      'Optimized Read Cost',
      `${sym}${optReadCost.toFixed(2)}`,
      `${optReads.toLocaleString()} reads/mo`,
    ),
    kpiCard(
      'Write + Storage Overhead',
      `${sym}${(writeOverhead + storageCost).toFixed(2)}`,
      `Writes ${sym}${writeOverhead.toFixed(2)} · Storage ${sym}${storageCost.toFixed(2)}`,
    ),
    kpiCard('Est. Net Monthly Savings', `${sym}${netSavings.toFixed(2)}`, `Estimate only (${currency})`),
  ].join('');
}

// Benchmarks (Section 11)
async function runBenchmarksUi() {
  const btn = $('btn-run-benchmarks');
  btn.disabled = true;
  $('benchmarks-status').textContent = 'Running Scenarios A–O on local server...';
  try {
    const res = await fetch('/api/benchmarks');
    if (!res.ok) throw Error('Local benchmark failed');
    const data = await res.json();
    $('benchmarks-status').textContent =
      `${data.disclaimer} (Generated ${new Date(data.generatedAt).toLocaleTimeString()})`;
    $('benchmarks-table').innerHTML = (data.scenarios || [])
      .map(
        (s) => `
      <tr>
        <td><strong>${esc(s.id)}</strong></td>
        <td>${esc(s.name)} · ${esc(s.unit)}</td>
        <td>${s.baselineReads.toLocaleString()}</td>
        <td>${s.optimizedReads.toLocaleString()}</td>
        <td>${s.extraWrites}</td>
        <td><strong>${s.reductionPct}%</strong></td>
        <td>${s.durationMs} ms</td>
        <td><span class="pill pill-ok">${s.verifiedEquivalent ? 'PASS' : 'FAIL'}</span></td>
        <td>${esc(s.notes)}</td>
      </tr>`,
      )
      .join('');
  } catch (err) {
    $('benchmarks-status').textContent = 'Benchmark execution failed: ' + err.message;
  } finally {
    btn.disabled = false;
  }
}

// Sample report generator (clearly marked Demo)
function loadSampleReport() {
  const sample = {
    schema: 'readpilot/1',
    version: '1.0.0',
    project: 'Sample Storefront (Demo)',
    mode: 'optimize',
    bypass: false,
    generatedAt: new Date().toISOString(),
    features: [
      {
        feature: 'Homepage',
        requests: 18,
        calls: 2,
        documents: 100,
        reused: 800,
        overlaps: 4,
        potential: 0,
        failures: 0,
        unmeasured: 0,
        sdkCached: 0,
        emptyQueries: 0,
        budget: 120,
        latency: { avgMs: 4.2, p50Ms: 1.1, p95Ms: 18.4, p99Ms: 22.1, samples: 18 },
      },
      {
        feature: 'Catalog',
        requests: 12,
        calls: 1,
        documents: 100,
        reused: 1100,
        overlaps: 2,
        potential: 0,
        failures: 0,
        unmeasured: 0,
        sdkCached: 0,
        emptyQueries: 0,
        budget: 150,
        latency: { avgMs: 2.8, p50Ms: 0.8, p95Ms: 12.0, p99Ms: 12.0, samples: 12 },
      },
      {
        feature: 'Checkout',
        requests: 4,
        calls: 4,
        documents: 4,
        reused: 0,
        overlaps: 0,
        potential: 0,
        failures: 0,
        unmeasured: 0,
        sdkCached: 0,
        emptyQueries: 0,
        budget: 10,
        latency: { avgMs: 19.5, p50Ms: 18.9, p95Ms: 23.0, p99Ms: 23.0, samples: 4 },
      },
    ],
    queries: [
      {
        query: 'activeProducts',
        features: ['Homepage', 'Catalog'],
        dataScope: 'public',
        requests: 30,
        calls: 3,
        documents: 200,
        reused: 1900,
        overlaps: 6,
        l1Hits: 24,
        l2Hits: 0,
        l3Hits: 0,
        invalidations: 1,
        latency: { avgMs: 3.6, p95Ms: 16.0 },
      },
      {
        query: 'paymentVerification',
        features: ['Checkout'],
        dataScope: 'critical',
        requests: 4,
        calls: 4,
        documents: 4,
        reused: 0,
        overlaps: 0,
        l1Hits: 0,
        l2Hits: 0,
        l3Hits: 0,
        invalidations: 0,
        latency: { avgMs: 19.5, p95Ms: 23.0 },
      },
    ],
    totals: {
      requests: 34,
      loaderExecutions: 7,
      l1Hits: 24,
      l2Hits: 0,
      l3Hits: 0,
      sdkCacheResponses: 0,
      sharedPending: 3,
      documentsReturned: 204,
      documentsReused: 1900,
      emptyQueries: 0,
      unmeasured: 0,
      failures: 0,
      invalidations: 1,
      targetedPatches: 2,
      cacheHitRatio: 70.59,
      latency: { avgMs: 5.5, p50Ms: 1.2, p95Ms: 21.0, p99Ms: 23.0, samples: 34 },
    },
    savings: {
      source: 'demo-sample',
      estimatedBaselineDocuments: 2104,
      measuredReturnedDocuments: 204,
      estimatedAvoidedDocuments: 1900,
      estimatedReductionPercent: 90.3,
    },
    cache: {
      entries: 1,
      maxEntries: 100,
      bytes: 18400,
      maxBytes: 16777216,
      version: '1',
      stats: { hits: 24, staleHits: 0, misses: 3, evictions: 0, invalidations: 1, expirations: 0 },
      items: [
        {
          label: 'activeProducts',
          dataScope: 'public',
          docCount: 100,
          hits: 24,
          ageMs: 12000,
          ttlMs: 60000,
          bytes: 18400,
          tags: ['collection:products'],
        },
      ],
    },
    listeners: 1,
    subscribers: 3,
    listenerDetails: {
      activeListeners: 1,
      activeSubscribers: 3,
      stats: {
        physicalRegistrations: 1,
        logicalSubscriptions: 3,
        duplicatesAvoided: 2,
        updatesReceived: 4,
        reconnections: 0,
        docsAdded: 100,
        docsModified: 2,
        docsRemoved: 0,
        errors: 0,
      },
      streams: [
        {
          label: 'activeProducts',
          dataScope: 'public',
          shared: true,
          subscribers: 3,
          updates: 4,
          lifetimeMs: 42000,
          paused: false,
          gracePending: false,
        },
      ],
    },
    recommendations: [],
    budgets: { passed: true, violations: [], warnings: [] },
  };
  addReport(sample, 'demo');
  setSection('overview');
}

// Live Localhost Telemetry (SSE)
let stream;
let headers = {};
function status(text, live = false) {
  $('sse-status').classList.toggle('live', live);
  $('sse-status').querySelector('span').textContent = text;
  $('btn-clear-server').disabled = !live;
  $('connect').textContent = live ? 'Disconnect' : 'Connect';
}
function clearLive() {
  state.reports = state.reports.filter((r) => r._source !== 'telemetry');
  state.activeIndex = state.reports.length - 1;
  syncSelector();
  renderAllViews();
}
async function initTelemetry() {
  status('Telemetry off');
  try {
    const cfg = await fetch('/api/config').then((r) => r.json());
    $('telemetry-config-box').textContent = JSON.stringify(cfg, null, 2);
    $('connect').disabled = !cfg.requireToken;
    if (cfg.requireToken) status('Disconnected');
  } catch {
    $('telemetry-config-box').textContent = 'Server unavailable';
  }
}
$('connect').onclick = async () => {
  if (stream) {
    stream.abort();
    return;
  }
  stream = new AbortController();
  headers = { 'X-ReadPilot-Token': $('token').value };
  $('token').value = '';
  try {
    const options = { headers, signal: stream.signal };
    const existing = await fetch('/api/reports', options);
    if (!existing.ok) throw Error('Check your dashboard token.');
    clearLive();
    for (const report of (await existing.json()).reports) addReport(report, 'telemetry');
    const res = await fetch('/api/events', options);
    if (!res.ok) throw Error('Cannot open the local event stream.');
    showError('');
    status('Stream connected', true);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const frames = (buffer + value).split('\n\n');
      buffer = frames.pop();
      for (const frame of frames) {
        if (frame.startsWith('event: report\n'))
          addReport(JSON.parse(frame.split('data: ')[1]), 'telemetry');
        if (frame.startsWith('event: cleared')) clearLive();
      }
    }
  } catch (e) {
    if (e.name !== 'AbortError') showError(e.message);
  } finally {
    headers = {};
    stream = null;
    status('Disconnected');
    renderAllViews();
  }
};
// Wire event handlers
document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.onclick = () => setSection(btn.dataset.section);
});
document.querySelectorAll('[data-jump]').forEach((btn) => {
  btn.onclick = () => setSection(btn.dataset.jump);
});
$('menu-toggle').onclick = () => $('sidebar').classList.toggle('open');
$('theme-toggle').onclick = toggleTheme;
$('settings-theme-btn').onclick = toggleTheme;
$('quick-import').onclick = () => $('file-input').click();
$('btn-import-file').onclick = () => $('file-input').click();
$('file-input').onchange = async () => {
  const f = $('file-input').files[0];
  if (f?.size > 262144) {
    showError('Report exceeds 256 KiB');
    $('file-input').value = '';
    return;
  }
  if (f) {
    try {
      if (addReport(JSON.parse(await f.text()), 'imported')) setSection('overview');
    } catch {
      showError('Could not parse JSON file.');
    }
  }
  $('file-input').value = '';
};
$('btn-import-paste').onclick = () => {
  try {
    if (addReport(JSON.parse($('paste-json').value), 'imported')) setSection('overview');
  } catch {
    showError('Invalid JSON pasted.');
  }
};
$('btn-export-report').onclick = () => {
  const r = activeReport();
  if (!r) return;
  const blob = new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `readpilot-report-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
};
$('report-selector').onchange = () => {
  state.activeIndex = Number($('report-selector').value);
  renderAllViews();
};
$('projects-table').onclick = (e) => {
  const btn = e.target.closest('[data-select-report]');
  if (btn) {
    state.activeIndex = Number(btn.dataset.selectReport);
    syncSelector();
    renderAllViews();
    setSection('overview');
  }
};
$('btn-load-sample-report').onclick = loadSampleReport;
$('btn-clear-reports').onclick = () => {
  if (!confirm('Remove all reports from this tab?')) return;
  state.reports = [];
  state.activeIndex = -1;
  syncSelector();
  renderAllViews();
};
$('btn-clear-server').onclick = async () => {
  if (confirm('Clear the local telemetry server buffer?')) {
    try {
      if (!(await fetch('/api/reports/clear', { headers, method: 'POST' })).ok) throw Error();
    } catch {
      showError('Could not clear server reports.');
    }
  }
};
$('query-search').oninput = () => renderInspector(activeReport());
$('demo-run').onclick = () => runSimulation(80);
$('demo-filter').onchange = renderDemoLog;
$('btn-run-benchmarks').onclick = runBenchmarksUi;
$('btn-copy-snippet').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('sdk-snippet').textContent);
  } catch {
    showError('Copy unavailable. Select the snippet to copy manually.');
    return;
  }
  $('btn-copy-snippet').textContent = 'Copied!';
  setTimeout(() => {
    $('btn-copy-snippet').textContent = 'Copy snippet';
  }, 1500);
};
[
  'cost-currency',
  'cost-read-price',
  'cost-write-price',
  'cost-storage-price',
  'cost-baseline-reads',
  'cost-reduction-pct',
  'cost-extra-writes',
  'cost-storage-gb',
].forEach((id) => {
  $(id).oninput = updateCostEstimator;
});

$('explore').onclick = loadSampleReport;
window.onresize = () => {
  if (state.section === 'comparison') drawDemoChart();
};
document.onkeydown = (e) => {
  if (e.key === 'Escape') $('sidebar').classList.remove('open');
};
// Initialize
renderAllViews();
updateCostEstimator();
initTelemetry();
