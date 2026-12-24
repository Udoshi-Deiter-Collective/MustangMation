const MAX_LISTED = 3;

/** "scene 2", "scenes 2 and 5", "scenes 2, 5 and 7", "scenes 2, 5, 7 and 3 more". */
export function formatChangedScenes(scenes: number[]): string {
  const sorted = [...new Set(scenes)].sort((a, b) => a - b);
  if (sorted.length === 0) return 'the narration';
  if (sorted.length === 1) return `scene ${sorted[0]}`;
  if (sorted.length <= MAX_LISTED) return `scenes ${sorted.slice(0, -1).join(', ')} and ${sorted[sorted.length - 1]}`;
  return `scenes ${sorted.slice(0, MAX_LISTED).join(', ')} and ${sorted.length - MAX_LISTED} more`;
}

export function narrationStaleMessage(scenes: number[]): string {
  return `Narration is out of date — ${formatChangedScenes(scenes)} changed.`;
}
