import { appendFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { AXE_WAIVERS } from './axe-waivers';

export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] as const;

export type AxeMode = 'gate' | 'report';

export interface AxeFinding {
  label: string;
  ruleId: string;
  impact: string;
  help: string;
  targets: string[];
}

export interface AxeScanOptions {
  label: string;
  include?: string;
  exclude?: string[];
}

function validateWaivers(): void {
  for (const waiver of AXE_WAIVERS) {
    if (!waiver.reason.trim() || !waiver.owner.trim()) {
      throw new Error(`axe waiver for ${waiver.ruleId} needs a reason and an owner`);
    }
    if (waiver.expires !== undefined) {
      const expiry = Date.parse(waiver.expires);
      if (Number.isNaN(expiry)) throw new Error(`axe waiver for ${waiver.ruleId} has an invalid expires date: ${waiver.expires}`);
      // Inclusive of the stated day; a waiver that has lapsed fails the scan so it is fixed or consciously renewed.
      if (Date.now() > expiry + 24 * 60 * 60 * 1000) throw new Error(`axe waiver for ${waiver.ruleId} expired on ${waiver.expires}`);
    }
  }
}

function isWaived(ruleId: string, target: string[]): boolean {
  const selector = target.join(' ');
  return AXE_WAIVERS.some((waiver) => waiver.ruleId === ruleId && waiver.selector === selector);
}

/** Runs axe for the WCAG 2.0/2.1 A and AA tags and returns every non-waived finding, one per violated rule. */
export async function scanAccessibility(page: Page, opts: AxeScanOptions): Promise<AxeFinding[]> {
  validateWaivers();
  // Web fonts change glyph metrics and therefore contrast boxes; spinners are deliberately not awaited.
  await page.evaluate(() => document.fonts.ready);
  let builder = new AxeBuilder({ page }).withTags([...AXE_TAGS]);
  if (opts.include) builder = builder.include(opts.include);
  for (const selector of opts.exclude ?? []) builder = builder.exclude(selector);
  const results = await builder.analyze();
  const findings: AxeFinding[] = [];
  for (const violation of results.violations) {
    const targets = violation.nodes
      .filter((node) => !isWaived(violation.id, node.target.map(String)))
      .map((node) => node.target.map(String).join(' '));
    if (targets.length === 0) continue;
    findings.push({
      label: opts.label,
      ruleId: violation.id,
      impact: violation.impact ?? 'minor',
      help: violation.help,
      targets,
    });
  }
  return findings;
}

/**
 * Scans the page. Every finding is attached to the report as an annotation and a JSON attachment; in 'gate' mode
 * (default) serious and critical findings fail the test, in 'report' mode nothing fails.
 */
export async function expectNoSeriousViolations(
  page: Page,
  testInfo: TestInfo,
  opts: AxeScanOptions & { mode?: AxeMode },
): Promise<void> {
  const mode = opts.mode ?? 'gate';
  const findings = await scanAccessibility(page, opts);
  for (const finding of findings) {
    testInfo.annotations.push({
      type: 'axe',
      description: `${finding.label} | ${finding.impact} | ${finding.ruleId} | ${finding.help} | ${finding.targets[0]}`,
    });
  }
  if (findings.length > 0) {
    await testInfo.attach(`axe-findings-${testInfo.annotations.length}.json`, {
      body: JSON.stringify(findings, null, 2),
      contentType: 'application/json',
    });
    // Also written to a stable path so the backlog can be built from test-results.
    appendFileSync(testInfo.outputPath('axe-findings.json'), `${JSON.stringify(findings)}\n`);
    // Passing tests lose their output directory, so a backlog run can also name a file that survives.
    if (process.env.AXE_FINDINGS_FILE) appendFileSync(process.env.AXE_FINDINGS_FILE, `${JSON.stringify({ project: testInfo.title, findings })}\n`);
  }
  // AXE_COLLECT=1 turns gates into reports so one local run lists every finding instead of stopping at the first.
  if (mode === 'report' || process.env.AXE_COLLECT === '1') return;
  const blocking = findings.filter((finding) => finding.impact === 'serious' || finding.impact === 'critical');
  const message = blocking
    .map((finding) => `${finding.label}: [${finding.impact}] ${finding.ruleId} - ${finding.help}\n    ${finding.targets.join('\n    ')}`)
    .join('\n');
  // Soft, so one run lists every screen that needs work; the test still fails.
  expect.soft(blocking, message).toEqual([]);
}
