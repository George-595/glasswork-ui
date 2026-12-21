import { describe, expect, it } from 'vitest';
import { ERROR_MIGRATIONS } from './migrations.ts';

/* MySQL DDL cannot roll back: one migration, one concern. */
describe('error migrations', () => {
  it('groups and alerts are two migrations, each making only its own table', () => {
    expect(ERROR_MIGRATIONS.map((m) => m.id)).toEqual(['001_error_groups', '002_error_alerts']);
    for (const driver of ['sqlite', 'postgres', 'mysql'] as const) {
      const [groups, alerts] = ERROR_MIGRATIONS.map((m) =>
        (typeof m.up === 'function' ? m.up(driver) : m.up).filter((s: string) =>
          s.startsWith('CREATE TABLE'),
        ),
      );
      expect(groups).toHaveLength(1);
      expect(groups?.[0]).toContain('CREATE TABLE error_groups');
      expect(alerts).toHaveLength(1);
      expect(alerts?.[0]).toContain('CREATE TABLE error_alerts');
    }
  });
});
