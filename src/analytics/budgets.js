/**
 * Configurable Read Budgets, Threshold Alerts & CI Regression Protection.
 *
 * Supports:
 * - Per-feature budgets
 * - Per-query budgets
 * - Session-wide total document budget
 * - Warning and failure thresholds
 * - Regression detection against a baseline report
 * - Never blocks application reads by default
 */
export class BudgetManager {
  #featureBudgets = new Map();
  #queryBudgets = new Map();
  #sessionBudget = null;
  #warnThresholdRatio;
  #alerted = new Set();
  #onAlert;

  constructor({
    featureBudgets = {},
    queryBudgets = {},
    sessionBudget = null,
    warnThresholdRatio = null,
    onAlert = null,
  } = {}) {
    for (const [k, v] of Object.entries(featureBudgets)) {
      if (!Number.isSafeInteger(v) || v < 0) throw new RangeError(`Invalid feature budget for ${k}`);
      this.#featureBudgets.set(k, v);
    }
    for (const [k, v] of Object.entries(queryBudgets)) {
      if (!Number.isSafeInteger(v) || v < 0) throw new RangeError(`Invalid query budget for ${k}`);
      this.#queryBudgets.set(k, v);
    }
    if (sessionBudget !== null && (!Number.isSafeInteger(sessionBudget) || sessionBudget < 0)) {
      throw new RangeError('Invalid session budget');
    }
    if (this.#queryBudgets.size > 499 || this.#featureBudgets.size > 499)
      throw RangeError('Too many budgets');
    this.#sessionBudget = sessionBudget;
    this.#warnThresholdRatio = warnThresholdRatio;
    this.#onAlert = onAlert;
  }

  reset() {
    this.#alerted.clear();
  }
  getFeatureBudget(feature) {
    return this.#featureBudgets.get(feature) ?? null;
  }

  getQueryBudget(query) {
    return this.#queryBudgets.get(query) ?? null;
  }

  getSessionBudget() {
    return this.#sessionBudget;
  }

  checkThresholds({
    feature,
    previousFeatureDocs,
    currentFeatureDocs,
    query,
    currentQueryDocs,
    totalSessionDocs,
  }) {
    const fBudget = this.#featureBudgets.get(feature);
    if (fBudget !== undefined && previousFeatureDocs <= fBudget && currentFeatureDocs > fBudget) {
      this.#emitOnce(`feature:exceeded:${feature}`, {
        type: 'feature-budget-exceeded',
        severity: 'error',
        feature,
        documents: currentFeatureDocs,
        budget: fBudget,
      });
    } else if (
      this.#warnThresholdRatio !== null &&
      fBudget !== undefined &&
      fBudget > 0 &&
      currentFeatureDocs >= Math.ceil(fBudget * this.#warnThresholdRatio) &&
      currentFeatureDocs <= fBudget
    ) {
      this.#emitOnce(`feature:warn:${feature}`, {
        type: 'feature-budget-warning',
        severity: 'warn',
        feature,
        documents: currentFeatureDocs,
        budget: fBudget,
      });
    }

    const qBudget = this.#queryBudgets.get(query);
    if (qBudget !== undefined && currentQueryDocs > qBudget) {
      this.#emitOnce(`query:exceeded:${query}`, {
        type: 'query-budget-exceeded',
        severity: 'error',
        query,
        documents: currentQueryDocs,
        budget: qBudget,
      });
    }

    if (this.#sessionBudget !== null && totalSessionDocs > this.#sessionBudget) {
      this.#emitOnce('session:exceeded', {
        type: 'session-budget-exceeded',
        severity: 'error',
        documents: totalSessionDocs,
        budget: this.#sessionBudget,
      });
    }
  }

  evaluate(report) {
    const violations = [];
    const warnings = [];

    for (const f of report.features ?? []) {
      if (f.budget !== null && f.budget !== undefined) {
        if (f.documents > f.budget) {
          violations.push({
            scope: 'feature',
            name: f.feature,
            documents: f.documents,
            budget: f.budget,
            overage: f.documents - f.budget,
          });
        } else if (
          this.#warnThresholdRatio !== null &&
          f.budget > 0 &&
          f.documents >= Math.ceil(f.budget * this.#warnThresholdRatio)
        ) {
          warnings.push({
            scope: 'feature',
            name: f.feature,
            documents: f.documents,
            budget: f.budget,
          });
        }
      }
    }

    for (const q of report.queries ?? []) {
      const limit = this.#queryBudgets.get(q.query);
      if (limit !== undefined && q.documents > limit) {
        violations.push({
          scope: 'query',
          name: q.query,
          documents: q.documents,
          budget: limit,
          overage: q.documents - limit,
        });
      }
    }

    const totalDocs =
      report.totals?.documentsReturned ??
      (report.features ?? []).reduce((acc, f) => acc + f.documents, 0);
    if (this.#sessionBudget !== null && totalDocs > this.#sessionBudget) {
      violations.push({
        scope: 'session',
        name: report.project ?? 'session',
        documents: totalDocs,
        budget: this.#sessionBudget,
        overage: totalDocs - this.#sessionBudget,
      });
    }

    return {
      limits: [
        ...(report.queries ?? [])
          .filter((q) => this.#queryBudgets.has(q.query))
          .map((q) => ({
            name: q.query,
            scope: 'query',
            documents: q.documents,
            budget: this.#queryBudgets.get(q.query),
          })),
        ...(this.#sessionBudget !== null
          ? [{ scope: 'session', name: 'Total', documents: totalDocs, budget: this.#sessionBudget }]
          : []),
      ],
      passed: violations.length === 0,
      violations,
      warnings,
    };
  }

  /**
   * Compares a current report against a baseline report to detect read regressions.
   */
  static compareAgainstBaseline(
    before,
    after,
    { maxIncreasePercent = 20, minDeltaDocs = 5, features = {}, queries = {} } = {},
  ) {
    const regressions = [],
      improvements = [];
    for (const [list, field, thresholds] of [
      ['features', 'feature', features],
      ['queries', 'query', queries],
    ]) {
      const base = new Map((before[list] ?? []).map((row) => [row[field], row.documents]));
      for (const row of after[list] ?? []) {
        const name = row[field],
          previous = base.get(name) ?? 0;
        const delta = row.documents - previous;
        const percentChange = previous ? +((100 * delta) / previous).toFixed(2) : null;
        const tolerance = Object.hasOwn(thresholds, name) ? thresholds[name] : maxIncreasePercent;
        if (
          !Number.isFinite(tolerance) ||
          tolerance < 0 ||
          !Number.isSafeInteger(minDeltaDocs) ||
          minDeltaDocs < 0
        )
          throw RangeError('Invalid regression tolerance');
        const result = {
          [field]: name,
          baselineDocuments: previous,
          currentDocuments: row.documents,
          deltaDocuments: delta,
          percentChange,
          suggestion: 'Review pagination, filter selectivity and repeated source executions.',
        };
        if (
          delta > 0 &&
          delta >= minDeltaDocs &&
          (previous === 0 || (100 * delta) / previous > tolerance)
        )
          regressions.push(result);
        if (delta < 0 && -delta >= minDeltaDocs) improvements.push(result);
      }
    }
    return { passed: !regressions.length, regressions, improvements };
  }

  #emitOnce(key, payload) {
    if (this.#alerted.has(key)) return;
    this.#alerted.add(key);
    try {
      this.#onAlert?.(payload);
    } catch (err) {
      console.error('ReadPilot budget alert handler failed', err);
    }
  }
}
