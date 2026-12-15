// Setup groups on a runner verdict (ADR-055): judgeRun's rule with the project's setup keys.
import { groupKey, parseYaml, type RunVerdict } from '@euta/core';
import { describe, expect, it } from 'vitest';
import { withSetupGroups } from '../src/services/verdict.js';

const SOURCE = (role = '') => `version: 1
name: S
steps:
  - group:
      name: 로그인
${role ? `      role: ${role}\n` : ''}      steps:
        - goto: /login
        - click: { target: { role: button, name: 로그인 } }
  - expect: { url: /home }
`;
const top = (src: string) => (parseYaml(src).value as { steps: unknown[] }).steps[0];
const failed: RunVerdict = { verdict: 'failed', reason: 'wording', stepId: '1.2', note: 'x', candidates: [], judgedAt: '2026-12-15T00:00:00.000Z' };

describe('withSetupGroups', () => {
  it('a failure inside a setup group becomes blocked (no reason / note, evidence kept)', () => {
    const v = withSetupGroups(failed, SOURCE(), new Set([groupKey(top(SOURCE()))]));
    expect(v).toEqual({ verdict: 'blocked', stepId: '1.2', candidates: [], judgedAt: failed.judgedAt, blockedBy: { stepId: '1', name: '로그인', key: groupKey(top(SOURCE())) } });
  });

  it('leaves other failures, role: check groups, passed / blocked verdicts and unknown steps alone', () => {
    const key = new Set([groupKey(top(SOURCE()))]);
    expect(withSetupGroups({ ...failed, stepId: '2' }, SOURCE(), key)).toEqual({ ...failed, stepId: '2' });
    expect(withSetupGroups(failed, SOURCE('check'), new Set([groupKey(top(SOURCE('check')))]))).toEqual(failed);
    expect(withSetupGroups(failed, SOURCE(), new Set())).toEqual(failed);
    expect(withSetupGroups({ ...failed, stepId: '9' }, SOURCE(), key)).toEqual({ ...failed, stepId: '9' });
    expect(withSetupGroups(failed, null, key)).toEqual(failed);
    const p: RunVerdict = { verdict: 'passed', judgedAt: failed.judgedAt };
    expect(withSetupGroups(p, SOURCE(), key)).toBe(p);
  });
});
