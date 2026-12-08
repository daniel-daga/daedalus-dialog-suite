import type { VobIndex, WorldOp } from '../../shared/worldTypes';

/**
 * Whether a batch reaches a light (#537, level-editor.md §16.46 decision 3).
 * Spacer's Compile Light bakes static lights into the world mesh, and the
 * editor cannot bake, so after such an edit the light the game shows is the
 * last bake's until Spacer runs again. Whether a light is static is not in the
 * index (`zCVobLight.isStatic` is held out of the catalogue), so every light
 * counts.
 *
 * Read against the index *before* the batch is applied: a delete or a reparent
 * renumbers what comes after it.
 */
export function opsTouchLights(ops: readonly WorldOp[], index: VobIndex): boolean {
  const classIndex = new Uint32Array(index.classIndex);
  const isLight = (name: string | undefined) => name === 'zCVobLight';
  return ops.some((op) => {
    if (op.op === 'AddVob') return isLight(op.to?.class ?? op.from?.class);
    if (!('vob' in op)) return false;
    const at = classIndex[op.vob];
    return at !== undefined && isLight(index.classes[at]);
  });
}
