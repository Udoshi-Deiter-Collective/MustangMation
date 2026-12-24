export interface AxeWaiver {
  ruleId: string;
  /** Violation target selector path joined with a space (`target.join(' ')`). */
  selector: string;
  reason: string;
  owner: string;
  expires?: string;
}

/** Starts empty on purpose: a waiver needs a reason and an owner, and shows up in review. */
export const AXE_WAIVERS: readonly AxeWaiver[] = [];
