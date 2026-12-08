// The pre-compile check of a world mesh re-exported for Spacer (#537,
// level-editor.md §16.46). The editor cannot compile a world — Spacer does —
// so what it owns is the look before the hand-off: everything here fails
// silently once Spacer has compiled it, and costs a re-export to find.
//
// - An object at the format's 16-bit cap: exporters cut it off there rather
//   than failing, so part of the world is simply gone.
// - A malformed portal material (`P:_`, `P:A_B_C`): no portal, dark interiors,
//   wrong room ownership. Only the malformed half of `checkPortalMaterials`
//   applies — sectors are what the compile produces, so an unknown one is not
//   a fault yet.
// - A re-export in other units, or moved off the origin, against the mesh it
//   replaces: every VOB is placed in the old mesh's space and would hang in
//   mid-air. These two are warnings: a world can legitimately grow.

import type { ZenBounds } from '../model/ops';
import type { MeshChunk } from '../render';
import type { ThreeDsObject } from '../assets/threeDs';
import { checkPortalMaterials } from './portalMaterials';

/** One picked `.3DS`: what `parse3ds` and `read3dsObjects` made of it. */
export interface WorldMeshPart {
  file: string;
  objects: readonly ThreeDsObject[];
  chunks: readonly MeshChunk[];
}

export type WorldMeshFinding =
  | { kind: 'object-at-limit'; severity: 'error'; file: string; object: string; count: number; of: 'faces' | 'vertices' }
  | { kind: 'portal-material-malformed'; severity: 'error'; file: string; material: string }
  /** The new mesh's diagonal over the old one's. */
  | { kind: 'scale-mismatch'; severity: 'warning'; ratio: number }
  /** How far the new mesh's centre is from the old one's, against the old diagonal. */
  | { kind: 'offset-mismatch'; severity: 'warning'; distance: number; diagonal: number };

export interface WorldMeshReport {
  bbox: ZenBounds | null;
  objects: number;
  triangles: number;
  /** Materials that mark a portal, malformed ones included. */
  portalMaterials: number;
  findings: WorldMeshFinding[];
}

/** 16 bits: what `.3DS` stores an object's vertex and face counts in. */
export const THREE_DS_OBJECT_LIMIT = 65535;
/** Outside half to twice the old size is a unit change, not an edit: metres
 *  for centimetres is a factor of 100. */
const SCALE_TOLERANCE = 2;
/** A centre moved by more than a quarter of the old diagonal. */
const OFFSET_TOLERANCE = 0.25;

function boundsOf(parts: readonly WorldMeshPart[]): ZenBounds | null {
  const box: ZenBounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const part of parts) {
    for (const chunk of part.chunks) {
      const positions = new Float32Array(chunk.positions);
      for (let at = 0; at < positions.length; at += 3) {
        for (let axis = 0; axis < 3; axis++) {
          box[axis] = Math.min(box[axis], positions[at + axis]);
          box[axis + 3] = Math.max(box[axis + 3], positions[at + axis]);
        }
      }
    }
  }
  return box[0] === Infinity ? null : box;
}

const diagonalOf = (box: ZenBounds) => Math.hypot(box[3] - box[0], box[4] - box[1], box[5] - box[2]);
const centreOf = (box: ZenBounds) => [0, 1, 2].map((axis) => (box[axis] + box[axis + 3]) / 2);

export function checkWorldMeshExport(
  parts: readonly WorldMeshPart[],
  current: ZenBounds | null,
): WorldMeshReport {
  const findings: WorldMeshFinding[] = [];
  let objects = 0;
  let triangles = 0;
  let portalMaterials = 0;

  for (const part of parts) {
    objects += part.objects.length;
    for (const object of part.objects) {
      for (const of of ['faces', 'vertices'] as const) {
        if (object[of] >= THREE_DS_OBJECT_LIMIT) {
          findings.push({ kind: 'object-at-limit', severity: 'error', file: part.file, object: object.name, count: object[of], of });
        }
      }
    }
    const materials = [...new Set(part.chunks.map((chunk) => chunk.name))];
    portalMaterials += materials.filter((material) => material.toUpperCase().startsWith('P:')).length;
    for (const problem of checkPortalMaterials({ materials, sectorNames: [] })) {
      if (problem.kind !== 'portal-material-malformed') continue;
      findings.push({ kind: 'portal-material-malformed', severity: 'error', file: part.file, material: problem.material });
    }
    for (const chunk of part.chunks) triangles += chunk.triangleCount;
  }

  const bbox = boundsOf(parts);
  if (bbox !== null && current !== null) {
    const diagonal = diagonalOf(current);
    if (diagonal > 0) {
      const ratio = diagonalOf(bbox) / diagonal;
      if (ratio > SCALE_TOLERANCE || ratio < 1 / SCALE_TOLERANCE) {
        findings.push({ kind: 'scale-mismatch', severity: 'warning', ratio });
      } else {
        const [a, b] = [centreOf(bbox), centreOf(current)];
        const distance = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        if (distance > diagonal * OFFSET_TOLERANCE) {
          findings.push({ kind: 'offset-mismatch', severity: 'warning', distance, diagonal });
        }
      }
    }
  }

  return { bbox, objects, triangles, portalMaterials, findings };
}
