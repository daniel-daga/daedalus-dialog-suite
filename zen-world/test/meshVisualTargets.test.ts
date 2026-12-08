// "Replace mesh…" (#419, architecture/level-editor.md §9): after the import and the
// compile, the new mesh is written to the selection through `SetVobProp.visual`
// — which *renames* a visual object and so can only land on a VOB that has a
// mesh to rename. Which of the selection that is, is decided here, before any
// op is built, so the binding's refusal is never what the user meets.

import { meshVisualTargets } from '../src/model';

/** The two columns the decision reads, per VOB. */
function reader(vobs: Array<[visual: string, type: string]>) {
  return {
    visual: (vob: number) => vobs[vob]?.[0] ?? null,
    visualType: (vob: number) => vobs[vob]?.[1] ?? null,
  };
}

describe('meshVisualTargets', () => {
  it('takes every VOB whose visual is a static mesh', () => {
    const vobs = reader([['BARREL.3DS', 'MULTI_RESOLUTION_MESH'], ['OLD_PLANK.3DS', 'MESH']]);

    expect(meshVisualTargets(vobs, [0, 1], 'NW_CRATE.3DS'))
      .toEqual({ targets: [0, 1], unchanged: [], refused: [] });
  });

  it('leaves a VOB that already carries the mesh, by its source or its compiled name', () => {
    // The same name with new contents is the Blender case: the compile alone
    // redraws it, and a rename onto itself would be an undo entry for nothing.
    const vobs = reader([['nw_crate.3ds', 'MULTI_RESOLUTION_MESH'], ['NW_CRATE.MRM', 'MULTI_RESOLUTION_MESH']]);

    expect(meshVisualTargets(vobs, [0, 1], 'NW_CRATE.3DS'))
      .toEqual({ targets: [], unchanged: [0, 1], refused: [] });
  });

  it('refuses a VOB with no visual object, a decal, a particle effect or a model', () => {
    // `UNKNOWN` is §14.1 1.7 — giving a VOB a visual decides its class, which
    // is its own card. The others hold a visual a mesh name would break.
    const vobs = reader([
      ['', 'UNKNOWN'],
      ['NW_DECAL.TGA', 'DECAL'],
      ['FIRE.PFX', 'PARTICLE_EFFECT'],
      ['CHESTBIG.MDS', 'MODEL'],
      ['BARREL.3DS', 'MULTI_RESOLUTION_MESH'],
    ]);

    expect(meshVisualTargets(vobs, [0, 1, 2, 3, 4, 9], 'NW_CRATE.3DS'))
      .toEqual({ targets: [4], unchanged: [], refused: [0, 1, 2, 3, 9] });
  });
});
