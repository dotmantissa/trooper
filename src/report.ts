import type { EvidenceMode, Report } from './domain/types.js';

export function incomplete(kind: string, reason: string, evidenceMode: EvidenceMode = 'offline'): Report {
  return { schemaVersion: 1, caseId: null, evidenceMode, verdict: 'INCONCLUSIVE', exitCode: 2,
    candidate: null, baseline: null, comparison: null, issues: [{ kind, reason }] };
}

function pros(amount: string | null): string {
  if (amount === null) return 'unknown';
  const padded = amount.padStart(19, '0');
  const fraction = padded.slice(-18).replace(/0+$/, '');
  return `${amount} wei (${padded.slice(0, -18)}${fraction ? `.${fraction}` : ''} PROS)`;
}

export function render(report: Report, format: 'human' | 'json'): string {
  if (format === 'json') return JSON.stringify(report, null, 2);
  const lines = [`${report.verdict}${report.caseId ? ` · ${report.caseId}` : ''} (exit ${report.exitCode})`,
    report.evidenceMode === 'rpc-checked' ? 'Independent RPC observations match the supplied bundles.' :
      report.evidenceMode === 'rpc-unverified' ? 'Independent RPC verification did not complete.' :
        'Evidence was not independently verified in this run.'];
  for (const [label, result] of [['Baseline', report.baseline], ['Candidate', report.candidate]] as const) {
    if (!result) continue;
    const { measures } = result;
    lines.push(`${label}: ${result.verdict} · ${result.source} · ${result.txHash}`,
      `  Declared payer: ${measures.declaredPayer ?? 'unknown'} | receipt payer: ${measures.receiptPayer ?? 'unknown'}`,
      `  Authorization: ${measures.authorization} | execution: ${measures.execution ?? 'unknown'} | actual fee source: ${measures.actualFeeSource ?? 'unknown'}`,
      `  Maximum gas budget: ${pros(measures.maxGasBudgetWei)} | observed quota debit: ${pros(measures.quotaDebitWei)}`,
      `  Receipt fee: ${pros(measures.receiptFeeWei)} | attributed settlement: ${pros(measures.settledFeeWei)}`);
    for (const check of result.assertions) {
      lines.push(`  ${check.verdict} ${check.id}: ${check.reason}${check.expected === null ? '' : ` Expected: ${check.expected}; observed: ${check.observed ?? 'unknown'}.`}`);
      if (check.verdict !== 'PASS' && check.evidence.length) {
        lines.push(`    Evidence: ${check.evidence.map((item) => `${item.source}${item.blockHash ? `@${item.blockHash}` : ''}`).join(', ')}`);
      }
    }
  }
  if (report.comparison) lines.push(`${report.comparison.verdict} ${report.comparison.id}: ${report.comparison.reason}`);
  for (const issue of report.issues) lines.push(`${issue.kind}: ${issue.reason}`);
  return lines.join('\n');
}
