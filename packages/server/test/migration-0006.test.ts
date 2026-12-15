// Migration 0006 (C11) on existing data: runs get a nullable `verdict` column; runs from before it keep
// every value and have no verdict (the MCP tools then say why).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, runMigrations } from '../src/db/index.js';
import { ADMIN_URL, dbUrl } from './db-urls.js';

describe('migration 0006 on existing data', () => {
  const name = `euta_t_mig6_${Date.now().toString(36)}`;
  const url = dbUrl(name);
  const tmp = mkdtempSync(join(tmpdir(), 'euta-mig6-'));

  afterAll(async () => {
    const c = new pg.Client({ connectionString: ADMIN_URL });
    await c.connect();
    await c.query(`drop database if exists "${name}" with (force)`);
    await c.end();
    rmSync(tmp, { recursive: true, force: true });
  });

  it('adds runs.verdict (null for existing runs) and keeps the rows', async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`create database "${name}"`);
    await admin.end();

    // Every migration before run_verdict only.
    cpSync(MIGRATIONS_DIR, tmp, { recursive: true });
    const journalPath = join(tmp, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
    const idx = journal.entries.findIndex((e) => e.tag.endsWith('_run_verdict'));
    expect(idx).toBeGreaterThan(0);
    journal.entries = journal.entries.slice(0, idx);
    writeFileSync(journalPath, JSON.stringify(journal));
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    try {
      await migrate(drizzle({ client: c }), { migrationsFolder: tmp });
      await c.query(`insert into users (id, name, email) values ('u1', 'Owner', 'o@example.com')`);
      await c.query(`insert into projects (id, name, browser, created_by) values ('p1', 'Legacy', '{"engine":"chromium"}', 'u1')`);
      await c.query(
        `insert into runs (id, project_id, kind, environment_name, source, requested_by_label, actor_type, time_limit_sec, record, status, error, result_files)
         values ('r1', 'p1', 'script', 'dev', 'web', 'Owner', 'user', 600, '{"video":false,"trace":false}', 'failed', 'element not found', 'present')`,
      );
    } finally {
      await c.end();
    }

    await runMigrations(url);

    const d = new pg.Client({ connectionString: url });
    await d.connect();
    try {
      const col = await d.query(`select data_type, is_nullable from information_schema.columns where table_name = 'runs' and column_name = 'verdict'`);
      expect(col.rows).toEqual([{ data_type: 'jsonb', is_nullable: 'YES' }]);
      const r = await d.query(`select status, error, result_files, verdict from runs where id = 'r1'`);
      expect(r.rows[0]).toEqual({ status: 'failed', error: 'element not found', result_files: 'present', verdict: null });
    } finally {
      await d.end();
    }
  });
});
