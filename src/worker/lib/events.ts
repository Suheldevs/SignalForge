import { newId, now } from "./util";

export function eventStmt(
  db: D1Database,
  tenantId: string,
  userId: string | null,
  entity: string,
  entityId: string | null,
  action: string,
  detail: Record<string, unknown> = {},
): D1PreparedStatement {
  return db
    .prepare(
      "INSERT INTO events (id, tenant_id, user_id, entity, entity_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(newId("ev"), tenantId, userId, entity, entityId, action, JSON.stringify(detail), now());
}

export async function logEvent(...args: Parameters<typeof eventStmt>): Promise<void> {
  await eventStmt(...args).run();
}
