import type { VobReader } from './vobTree';

/**
 * Which of a selection a replaced mesh is written to (#419, architecture/level-editor.md
 * §9, "Replace mesh…") — decided before any op is built.
 *
 * `SetVobProp.visual` *renames* the VOB's visual object; it does not give a VOB
 * a new one. So a `.3DS` can only land on a VOB whose visual already is a static
 * mesh — `zCProgMeshProto` (`MULTI_RESOLUTION_MESH`) or `zCMesh` (`MESH`), the
 * two classes a `.3DS` compiles to. Everything else is refused here rather than
 * at the binding: a VOB with no visual object (`UNKNOWN`, §14.1 1.7 — its own
 * card, maintainer 2026-12-08), and a decal, particle effect or model, whose
 * visual object a mesh name would leave pointing at the wrong kind of file.
 *
 * A VOB already carrying the mesh — by its source name or the compiled one —
 * is unchanged: the compile alone redraws it, and renaming it onto itself
 * would be an undo entry for nothing.
 */
export interface MeshVisualTargets {
  targets: number[];
  unchanged: number[];
  refused: number[];
}

const MESH_VISUAL_TYPES: ReadonlySet<string> = new Set(['MULTI_RESOLUTION_MESH', 'MESH']);

function stem(name: string): string {
  const bare = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
  const dot = bare.lastIndexOf('.');
  return (dot <= 0 ? bare : bare.slice(0, dot)).toUpperCase();
}

export function meshVisualTargets(
  reader: Pick<VobReader, 'visual' | 'visualType'>,
  vobs: readonly number[],
  visual: string,
): MeshVisualTargets {
  const wanted = stem(visual);
  const result: MeshVisualTargets = { targets: [], unchanged: [], refused: [] };
  for (const vob of vobs) {
    const type = reader.visualType(vob);
    const current = reader.visual(vob);
    if (type === null || current === null || !MESH_VISUAL_TYPES.has(type)) result.refused.push(vob);
    else if (stem(current) === wanted) result.unchanged.push(vob);
    else result.targets.push(vob);
  }
  return result;
}
