/** Versioned config storage. Every write creates a new version row; activation
 *  archives the previous active row in the same D1 batch, so a run can always
 *  be traced to the exact rules it used. */
import { ConfigSchemas, CONFIG_KINDS, type ConfigKind, type EngineConfigs } from "../../shared/schemas";
import { HttpError, newId, now, parseJson } from "../lib/util";

export interface ConfigRow<K extends ConfigKind = ConfigKind> {
  id: string;
  kind: K;
  version: number;
  status: "draft" | "active" | "archived";
  data: EngineConfigs[K];
  origin: string;
  note: string | null;
  created_by: string | null;
  created_at: number;
  activated_at: number | null;
}

type RawRow = Omit<ConfigRow, "data"> & { data: string };

const hydrate = (r: RawRow): ConfigRow => ({ ...r, data: parseJson(r.data, {} as never) });

export async function listVersions(db: D1Database, tenantId: string, kind: ConfigKind): Promise<ConfigRow[]> {
  const { results } = await db
    .prepare("SELECT * FROM config_versions WHERE tenant_id = ? AND kind = ? ORDER BY version DESC LIMIT 50")
    .bind(tenantId, kind)
    .all<RawRow>();
  return results.map(hydrate);
}

/** Latest row per kind for a given status ('active' for runs, 'draft' for review). */
export async function latestByStatus(
  db: D1Database,
  tenantId: string,
  status: "active" | "draft",
): Promise<Partial<{ [K in ConfigKind]: ConfigRow<K> }>> {
  const { results } = await db
    .prepare(
      `SELECT * FROM config_versions c WHERE tenant_id = ? AND status = ?
       AND version = (SELECT MAX(version) FROM config_versions WHERE tenant_id = c.tenant_id AND kind = c.kind AND status = ?)`,
    )
    .bind(tenantId, status, status)
    .all<RawRow>();
  const out: Partial<Record<ConfigKind, ConfigRow>> = {};
  for (const r of results) out[r.kind] = hydrate(r);
  return out as Partial<{ [K in ConfigKind]: ConfigRow<K> }>;
}

export async function activeConfigs(db: D1Database, tenantId: string) {
  const a = await latestByStatus(db, tenantId, "active");
  if (!a.crawler || !a.intelligence || !a.filters) return null;
  return { crawler: a.crawler, intelligence: a.intelligence, filters: a.filters };
}

/** Validates and inserts a new version. Returns the version number. */
export async function createVersion<K extends ConfigKind>(
  db: D1Database,
  tenantId: string,
  kind: K,
  data: unknown,
  opts: { origin: string; userId: string | null; status: "draft" | "active"; note?: string },
): Promise<number> {
  if (!CONFIG_KINDS.includes(kind)) throw new HttpError(400, "Unknown config kind");
  const parsed = ConfigSchemas[kind].safeParse(data);
  if (!parsed.success) throw new HttpError(422, "Invalid configuration", parsed.error.flatten());

  const max = await db
    .prepare("SELECT COALESCE(MAX(version), 0) AS v FROM config_versions WHERE tenant_id = ? AND kind = ?")
    .bind(tenantId, kind)
    .first<{ v: number }>();
  const version = (max?.v ?? 0) + 1;
  const t = now();
  const stmts: D1PreparedStatement[] = [];
  if (opts.status === "active") {
    stmts.push(
      db
        .prepare("UPDATE config_versions SET status = 'archived' WHERE tenant_id = ? AND kind = ? AND status = 'active'")
        .bind(tenantId, kind),
    );
  }
  // Only one pending draft per kind: older drafts are superseded.
  stmts.push(
    db
      .prepare("UPDATE config_versions SET status = 'archived' WHERE tenant_id = ? AND kind = ? AND status = 'draft'")
      .bind(tenantId, kind),
  );
  stmts.push(
    db
      .prepare(
        `INSERT INTO config_versions (id, tenant_id, kind, version, status, data, origin, note, created_by, created_at, activated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        newId("cfg"),
        tenantId,
        kind,
        version,
        opts.status,
        JSON.stringify(parsed.data),
        opts.origin,
        opts.note ?? null,
        opts.userId,
        t,
        opts.status === "active" ? t : null,
      ),
  );
  await db.batch(stmts);
  return version;
}

/** Make an existing version (draft or archived) the active one. */
export async function activateVersion(db: D1Database, tenantId: string, kind: ConfigKind, version: number) {
  const row = await db
    .prepare("SELECT id FROM config_versions WHERE tenant_id = ? AND kind = ? AND version = ?")
    .bind(tenantId, kind, version)
    .first<{ id: string }>();
  if (!row) throw new HttpError(404, "Config version not found");
  await db.batch([
    db
      .prepare("UPDATE config_versions SET status = 'archived' WHERE tenant_id = ? AND kind = ? AND status = 'active'")
      .bind(tenantId, kind),
    db
      .prepare("UPDATE config_versions SET status = 'active', activated_at = ? WHERE id = ?")
      .bind(now(), row.id),
  ]);
}
