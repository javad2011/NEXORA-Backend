import type { Database } from '../../db/client.js';
import { auditLogs } from '../../db/schema.js';

export interface AuditEntry {
  action: string;
  ownerId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown>;
}

export interface AuditService {
  record(entry: AuditEntry): Promise<void>;
}

export function createAuditService(db: Database): AuditService {
  return {
    async record(entry) {
      await db.insert(auditLogs).values({
        action: entry.action,
        ownerId: entry.ownerId ?? null,
        ipAddress: entry.ipAddress ?? null,
        userAgent: entry.userAgent ?? null,
        metadata: entry.metadata ?? {},
      });
    },
  };
}
