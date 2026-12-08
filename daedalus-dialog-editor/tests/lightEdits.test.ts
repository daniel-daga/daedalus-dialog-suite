import { describe, it, expect } from '@jest/globals';
import type { VobIndex, WorldOp } from '../src/shared/worldTypes';
import { opsTouchLights } from '../src/renderer/world/lightEdits';

/**
 * The light bake goes stale with the next light edit (#537, level-editor.md
 * §16.46 decision 3): Spacer's Compile Light bakes static lights into the
 * mesh, and the editor cannot. So an edit that reaches a `zCVobLight` is what
 * the surface warns about.
 */

/** A two-VOB index: a plain VOB at 0, a light at 1. */
const INDEX = {
  classes: ['zCVob', 'zCVobLight'],
  classIndex: new Uint32Array([0, 1]).buffer,
} as unknown as VobIndex;

const move = (vob: number) => ({ op: 'MoveVob', vob, path: `${vob}`, from: [0, 0, 0], to: [1, 0, 0] }) as unknown as WorldOp;

describe('opsTouchLights', () => {
  it('is true for an edit to a light, and false for one to anything else', () => {
    expect(opsTouchLights([move(1)], INDEX)).toBe(true);
    expect(opsTouchLights([move(0)], INDEX)).toBe(false);
    expect(opsTouchLights([move(0), move(1)], INDEX)).toBe(true);
  });

  it('reads a light being added by the class it is added as', () => {
    const add = (className: string) => ({
      op: 'AddVob', vob: 2, path: '2', parentPath: null, from: null, to: { class: className, position: [0, 0, 0] },
    }) as unknown as WorldOp;
    expect(opsTouchLights([add('zCVobLight')], INDEX)).toBe(true);
    expect(opsTouchLights([add('oCItem')], INDEX)).toBe(false);
  });

  it('ignores waynet ops, which name no VOB', () => {
    const waypoint = { op: 'MoveWaypoint', name: 'WP_1', from: [0, 0, 0], to: [1, 0, 0] } as unknown as WorldOp;
    expect(opsTouchLights([waypoint], INDEX)).toBe(false);
  });
});
