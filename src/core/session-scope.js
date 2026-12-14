/**
 * Encapsulates project, database, tenant, user session, and permission context.
 * Tracks a monotonic `epoch` incremented on every auth change, account switch,
 * or logout so in-flight reads from a previous session can never populate cache
 * or deliver stale data to the new session.
 */
export class SessionScope {
  #projectId;
  #databaseId;
  #tenantId;
  #userId;
  #role;
  #permissions;
  #strict;
  #epoch = 1;
  #nonce = crypto.randomUUID();
  #listeners = new Set();

  constructor({
    projectId = 'default-project',
    databaseId = '(default)',
    tenantId = 'default',
    userId = null,
    role = null,
    permissions = null,
    strict = false,
  } = {}) {
    this.#projectId = String(projectId);
    this.#databaseId = String(databaseId);
    this.#tenantId = String(tenantId);
    this.#userId = userId === undefined ? null : userId === null ? null : String(userId);
    this.#role = role ? String(role) : null;
    this.#permissions = Array.isArray(permissions) ? [...permissions].map(String).sort() : null;
    this.#strict = Boolean(strict);
  }

  get projectId() {
    return this.#projectId;
  }
  get databaseId() {
    return this.#databaseId;
  }
  get tenantId() {
    return this.#tenantId;
  }
  get userId() {
    return this.#userId;
  }
  get role() {
    return this.#role;
  }
  get strict() {
    return this.#strict;
  }
  get epoch() {
    return this.#epoch;
  }

  get scopeKey() {
    return this.#strict && !this.#userId ? null : this.#nonce;
  }
  #boundary() {
    return JSON.stringify([
      this.#projectId,
      this.#databaseId,
      this.#tenantId,
      this.#userId,
      this.#role,
      this.#permissions,
    ]);
  }

  /**
   * Updates session identity (e.g. login, account switch, role change, tenant change).
   * Returns true if the security boundary changed (triggering cache/listener isolation).
   */
  update({ projectId, databaseId, tenantId, userId, role, permissions } = {}) {
    const prevKey = this.#boundary();
    if (projectId !== undefined) this.#projectId = String(projectId);
    if (databaseId !== undefined) this.#databaseId = String(databaseId);
    if (tenantId !== undefined) this.#tenantId = String(tenantId);
    if (userId !== undefined) this.#userId = userId === null ? null : String(userId);
    if (role !== undefined) this.#role = role === null ? null : String(role);
    if (permissions !== undefined) {
      this.#permissions = Array.isArray(permissions) ? [...permissions].map(String).sort() : null;
    }
    const nextKey = this.#boundary();
    if (prevKey !== nextKey) {
      this.#nonce = crypto.randomUUID();
      this.#epoch++;
      this.#notify({ type: 'scope-changed', epoch: this.#epoch });
      return true;
    }
    return false;
  }

  /**
   * Clears user identity on logout and advances the session epoch.
   */
  logout() {
    this.#userId = null;
    this.#role = null;
    this.#permissions = null;
    this.#nonce = crypto.randomUUID();
    this.#epoch++;
    this.#notify({ type: 'logout', epoch: this.#epoch });
  }

  onChange(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(event) {
    for (const fn of [...this.#listeners]) {
      try {
        fn(event);
      } catch (err) {
        console.error('ReadPilot session listener failed', err);
      }
    }
  }

  snapshot() {
    return {
      projectId: this.#projectId,
      databaseId: this.#databaseId,
      tenantId: this.#tenantId,
      authenticated: this.#userId !== null,
      strict: this.#strict,
      epoch: this.#epoch,
      scopeKey: this.scopeKey,
    };
  }
}
