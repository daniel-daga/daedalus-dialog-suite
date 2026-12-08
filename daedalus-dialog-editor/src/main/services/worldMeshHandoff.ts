import { promises as fs } from 'node:fs';
import path from 'node:path';
import { checkWorldMeshExport, parse3ds, read3dsObjects, type WorldMeshPart, type WorldMeshReport, type ZenBounds } from 'zen-world';
import { planMeshImport, type MeshImportPlan } from './meshImport';

/**
 * Replacing a world's mesh (#537, level-editor.md §16.46): the editor's half
 * of a hand-off to Spacer, which alone compiles a world. The parts a person
 * re-exported are read and checked here — what fails silently once Spacer has
 * compiled it — and planned into the GMBT project's asset folder exactly as
 * "Replace mesh…" plans a VOB's mesh (#419): only the project's own folders,
 * the last in mount order, over a file of the same name where one is kept.
 *
 * Nothing is refused for what the check finds. Its findings are the person's
 * to weigh: a world can grow, and a portal name this reads as malformed may be
 * one a mod means. Only a file this cannot read at all is refused.
 */

export interface WorldMeshHandoff {
  /** The parts' file names, in the order they were picked. */
  files: string[];
  report: WorldMeshReport;
  plans: MeshImportPlan[];
  /** Textures the parts name that were not beside them, upper-cased, once each. */
  missingTextures: string[];
}

async function readPart(file: string): Promise<WorldMeshPart> {
  const name = path.basename(file).toUpperCase();
  const bytes = await fs.readFile(file);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const parsed = parse3ds(buffer, name);
  const objects = read3dsObjects(buffer);
  if (parsed === null || objects === null) {
    throw new Error(`${name} is not a readable .3DS: it holds no mesh this editor can read`);
  }
  return { file: name, objects, chunks: parsed.chunks };
}

export async function planWorldMeshHandoff(
  files: readonly string[],
  assetDirs: readonly string[],
  current: ZenBounds | null,
): Promise<WorldMeshHandoff> {
  const seen = new Set<string>();
  for (const file of files) {
    const name = path.basename(file).toUpperCase();
    if (seen.has(name)) {
      throw new Error(`Two parts are named ${name}: the game finds files by name alone, so one would hide the other`);
    }
    seen.add(name);
  }

  const parts: WorldMeshPart[] = [];
  for (const file of files) parts.push(await readPart(file));
  const plans: MeshImportPlan[] = [];
  for (const file of files) plans.push(await planMeshImport(file, assetDirs));

  return {
    files: parts.map((part) => part.file),
    report: checkWorldMeshExport(parts, current),
    plans,
    missingTextures: [...new Set(plans.flatMap((plan) => plan.missingTextures))],
  };
}
