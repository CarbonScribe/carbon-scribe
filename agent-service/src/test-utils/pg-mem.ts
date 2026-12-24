import { DataType, newDb, type IMemoryDb } from "pg-mem";

/**
 * A pg-mem database with the Postgres functions agent-service's migrations
 * use but pg-mem doesn't ship.
 *
 * - `timezone(text, timestamptz)`: the function form of `AT TIME ZONE`.
 *   Migration 004 indexes `timezone('UTC', occurred_at)::date`, because
 *   real Postgres rejects `occurred_at::date` on a TIMESTAMPTZ in an index
 *   (42P17: the cast depends on the session TimeZone, so it isn't
 *   IMMUTABLE). pg-mem keeps timestamps as UTC instants, so converting to
 *   UTC returns the same value. Other zones aren't needed, so they throw
 *   rather than silently giving a wrong answer.
 */
export function newAgentServiceDb(): IMemoryDb {
  const db = newDb();
  db.public.registerFunction({
    name: "timezone",
    args: [DataType.text, DataType.timestamptz],
    returns: DataType.timestamp,
    implementation: (zone: string, value: Date) => {
      if (zone.toUpperCase() !== "UTC") {
        throw new Error(
          `pg-mem timezone(): only 'UTC' is supported, got '${zone}'`,
        );
      }
      return value;
    },
  });
  return db;
}
