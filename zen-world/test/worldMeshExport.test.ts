// The pre-compile check of a world mesh re-exported for Spacer (#537,
// level-editor.md §16.46): what fails silently once Spacer has compiled it.

import { checkWorldMeshExport, type WorldMeshPart } from '../src/validate';
import type { MeshChunk } from '../src/render';

function chunk(name: string, positions: number[]): MeshChunk {
  return {
    name, texture: `${name}.TGA`, group: 0, color: [255, 255, 255, 255],
    alphaFunc: 0, texAniMapMode: 0, texAniFps: 0, texAniMapDir: [0, 0],
    envMapping: false, envMappingStrength: 0, waveMode: 0, waveSpeed: 0, waveMaxAmplitude: 0, waveGridSize: 0,
    ignoreSun: false, disableLightmap: false,
    vertexCount: positions.length / 3, triangleCount: 1,
    positions: new Float32Array(positions).buffer, normals: new Float32Array(positions.length).buffer,
    uvs: new Float32Array((positions.length / 3) * 2).buffer, indices: new Uint32Array([0, 1, 2]).buffer, lights: null,
  };
}

/** A part spanning the box from `min` to `max`, with the given materials. */
function part(file: string, min: number[], max: number[], materials = ['GROUND'], objects = [{ name: 'TERRAIN', vertices: 3, faces: 1 }]): WorldMeshPart {
  return {
    file,
    objects,
    chunks: materials.map((material) => chunk(material, [...min, ...max, min[0], max[1], min[2]])),
  };
}

const CURRENT: [number, number, number, number, number, number] = [-1000, -100, -1000, 1000, 500, 1000];

describe('checkWorldMeshExport', () => {
  it('passes a re-export of the same world, and reports its size', () => {
    const report = checkWorldMeshExport([part('WORLD.3DS', [-1000, -100, -1000], [1000, 500, 1000])], CURRENT);
    expect(report.findings).toEqual([]);
    expect(report.bbox).toEqual([-1000, -100, -1000, 1000, 500, 1000]);
    expect(report.objects).toBe(1);
  });

  it('takes the union of several parts — a large world is several objects', () => {
    const report = checkWorldMeshExport([
      part('WEST.3DS', [-1000, -100, -1000], [0, 500, 1000]),
      part('EAST.3DS', [0, -100, -1000], [1000, 500, 1000]),
    ], CURRENT);
    expect(report.findings).toEqual([]);
    expect(report.bbox).toEqual([-1000, -100, -1000, 1000, 500, 1000]);
  });

  it('names an object at the .3DS limit, where an exporter cuts it off', () => {
    const report = checkWorldMeshExport([part('WORLD.3DS', [-1000, -100, -1000], [1000, 500, 1000], ['GROUND'], [
      { name: 'TERRAIN', vertices: 40000, faces: 65535 },
      { name: 'CAVES', vertices: 65535, faces: 1000 },
    ])], CURRENT);
    expect(report.findings).toEqual([
      { kind: 'object-at-limit', severity: 'error', file: 'WORLD.3DS', object: 'TERRAIN', count: 65535, of: 'faces' },
      { kind: 'object-at-limit', severity: 'error', file: 'WORLD.3DS', object: 'CAVES', count: 65535, of: 'vertices' },
    ]);
  });

  it('names a malformed portal material, and leaves sectors alone: the compile makes them', () => {
    const report = checkWorldMeshExport([part('WORLD.3DS', [-1000, -100, -1000], [1000, 500, 1000],
      ['P:CAVE_', 'P:_', 'P:A_B_C', 'P:NOWHERE_ELSE', 'S:HUT'])], CURRENT);
    expect(report.findings).toEqual([
      { kind: 'portal-material-malformed', severity: 'error', file: 'WORLD.3DS', material: 'P:_' },
      { kind: 'portal-material-malformed', severity: 'error', file: 'WORLD.3DS', material: 'P:A_B_C' },
    ]);
    expect(report.portalMaterials).toBe(4);
  });

  it('warns about a re-export in other units: every VOB would hang in mid-air', () => {
    // Metres instead of centimetres: a hundredth of the size.
    const report = checkWorldMeshExport([part('WORLD.3DS', [-10, -1, -10], [10, 5, 10])], CURRENT);
    expect(report.findings).toEqual([
      { kind: 'scale-mismatch', severity: 'warning', ratio: expect.closeTo(0.01, 3) },
    ]);
  });

  it('warns about a re-export moved off the origin', () => {
    const report = checkWorldMeshExport([part('WORLD.3DS', [0, -100, 0], [2000, 500, 2000])], CURRENT);
    expect(report.findings).toEqual([
      { kind: 'offset-mismatch', severity: 'warning', distance: expect.closeTo(1414.2, 0), diagonal: expect.closeTo(2891.4, 0) },
    ]);
  });

  it('compares nothing when there is no current mesh to compare against', () => {
    const report = checkWorldMeshExport([part('WORLD.3DS', [-10, -1, -10], [10, 5, 10])], null);
    expect(report.findings).toEqual([]);
  });
});
