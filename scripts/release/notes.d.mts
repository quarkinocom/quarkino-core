/** Types for `notes.mjs`, the release job's commit notes kept under GitHub's release body limit. */
export declare const NOTES_BUDGET: number;
export declare function fitNotes(
  notes: string,
  options?: { budget?: number; compareUrl?: string },
): string;
export declare function generateNotes(config: unknown, context: unknown): Promise<string>;
