// Run verdicts (ADR-051 · ADR-055). The engine's `judgeRun` needs a browser to read the DOM snapshots
// of a run, and only the runner has one (the server image has none), so the runner runs `euta judge`
// on the engine run folder and uploads `verdict.json` with the result files. At finish the server adds
// the project context the runner lacks — top-level steps shared by K scripts are setup, a failure there
// is "blocked" (the same rule judgeRun applies with `setupGroups`) — and stores the verdict on the run,
// so it outlives the result files.
import { groupKey, parseYaml, setupGroupKeys, VERDICT_FILE, type RunVerdict } from '@euta/core';
import { describeStep, stepText } from '@euta/core/describe';
import { and, eq, isNull } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import type { DbOrTx } from '../db/index.js';
import { scripts, scriptVersions } from '../db/schema.js';
import type { RunRow } from './runs.js';

/** A top-level step in this many scripts of the project is setup (the app's K, ADR-051 §3). */
export const SETUP_GROUP_K = 3;
const VERDICT_KINDS = new Set(['passed', 'failed', 'blocked', 'broken']);
const MAX_VERDICT_BYTES = 512 * 1024;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** `verdict.json` the runner uploaded, or null (none, too large, unreadable, not a verdict). */
export async function readUploadedVerdict(ctx: AppContext, projectId: string, runId: string): Promise<RunVerdict | null> {
  const f = await ctx.results.get(projectId, runId, VERDICT_FILE);
  if (!f) return null;
  if (f.size > MAX_VERDICT_BYTES) {
    f.stream.destroy();
    return null;
  }
  const chunks: Buffer[] = [];
  for await (const c of f.stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array));
  let v: unknown;
  try {
    v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
  return isObj(v) && typeof v.verdict === 'string' && VERDICT_KINDS.has(v.verdict) ? (v as unknown as RunVerdict) : null;
}

/** Setup keys of a project: top-level steps that SETUP_GROUP_K live scripts share (current versions). */
export async function setupGroupsOf(db: DbOrTx, projectId: string): Promise<Set<string>> {
  const rows = await db
    .select({ source: scriptVersions.source })
    .from(scripts)
    .innerJoin(scriptVersions, and(eq(scriptVersions.scriptId, scripts.id), eq(scriptVersions.version, scripts.currentVersion)))
    .where(and(eq(scripts.projectId, projectId), isNull(scripts.deletedAt)));
  return setupGroupKeys(
    rows.map((r) => parseYaml(r.source).value),
    SETUP_GROUP_K,
  );
}

/**
 * judgeRun's setup rule with the project's setup keys: a failure inside a top-level step whose key is
 * a setup key is "blocked" (target evidence kept, no reason), unless the group says `role: check`.
 * `scriptSource` is the version the run used.
 */
export function withSetupGroups(v: RunVerdict, scriptSource: string | null, setup: ReadonlySet<string>): RunVerdict {
  if (v.verdict === 'passed' || v.verdict === 'blocked' || !v.stepId || !scriptSource || !setup.size) return v;
  const doc = parseYaml(scriptSource).value as { steps?: unknown[] } | null;
  const topId = v.stepId.split('.')[0]!;
  const top = Array.isArray(doc?.steps) ? doc.steps[Number(topId) - 1] : undefined;
  if (top === undefined) return v;
  const group = isObj(top) && isObj(top.group) ? top.group : undefined;
  if (group?.role === 'check') return v;
  const key = groupKey(top);
  if (!setup.has(key)) return v;
  const name = typeof group?.name === 'string' ? group.name : stepText(describeStep(top));
  const { reason: _reason, note: _note, ...rest } = v;
  void _reason;
  void _note;
  return { ...rest, verdict: 'blocked', blockedBy: { stepId: topId, name, key } };
}

/** The verdict to store when a run finishes failed / error (null when the runner sent none). */
export async function verdictAtFinish(ctx: AppContext, r: RunRow): Promise<RunVerdict | null> {
  const uploaded = await readUploadedVerdict(ctx, r.projectId, r.id);
  if (!uploaded) return null;
  return withSetupGroups(uploaded, r.scriptSource, await setupGroupsOf(ctx.db, r.projectId));
}

const STATUS_KO: Record<string, string> = { timeout: '시간 초과', cancelled: '취소', aborted: '중단', skipped: '건너뜀' };

/** Verdict of a run for the MCP tools: the stored one, `passed` for passed runs, else null + why. */
export function verdictOf(r: RunRow): { verdict: RunVerdict | { verdict: 'passed' } | null; verdictNote?: string } {
  if (r.kind === 'suite') return { verdict: null, verdictNote: '테스트 세트 — 항목별 판정은 get_run 의 children' };
  if (r.status === 'passed') return { verdict: { verdict: 'passed' } };
  if (r.status === 'failed' || r.status === 'error') {
    if (r.verdict) return { verdict: r.verdict };
    if (r.source === 'local_upload') return { verdict: null, verdictNote: '판정 없음 — 올린 로컬 실행 폴더에 판정(verdict.json)이 없음' };
    return {
      verdict: null,
      verdictNote:
        r.resultFiles === 'expired' ? '판정 없음 — 판정을 저장하기 전 실행이고 결과 파일도 만료됨' : '판정 없음 — 러너가 판정을 올리지 않은 실행(판정 기능 이전 실행 · 판정 실패)',
    };
  }
  if (r.status === 'queued' || r.status === 'leased' || r.status === 'running') return { verdict: null, verdictNote: '아직 끝나지 않은 실행' };
  return { verdict: null, verdictNote: `판정 대상 아님 — ${STATUS_KO[r.status] ?? r.status}` };
}

/** One-line form for lists: kind, reason, failing step and what blocked it. */
export function verdictBrief(r: RunRow): { verdict: Record<string, unknown> | null; verdictNote?: string } {
  const { verdict: v, verdictNote } = verdictOf(r);
  if (!v) return { verdict: null, ...(verdictNote ? { verdictNote } : {}) };
  const full = v as RunVerdict;
  return {
    verdict: {
      verdict: full.verdict,
      ...(full.reason ? { reason: full.reason } : {}),
      ...(full.stepId ? { stepId: full.stepId } : {}),
      ...(full.step ? { step: full.step } : {}),
      ...(full.blockedBy ? { blockedBy: { stepId: full.blockedBy.stepId, name: full.blockedBy.name } } : {}),
      ...(full.firstCheck ? { firstCheck: true } : {}),
    },
  };
}
