import { describe, it, expect, beforeEach } from '@jest/globals';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planWorldMeshHandoff } from '../src/main/services/worldMeshHandoff';

/**
 * The world-mesh hand-off (#537, level-editor.md §16.46): the `.3DS` parts a
 * person re-exported are read and checked before anything is copied, then
 * planned into the GMBT project's asset folder the way "Replace mesh…" plans a
 * VOB's mesh. Real files in a temp folder, as `meshImport.test.ts` does.
 */

function chunk(id: number, payload: number[], ...children: Uint8Array[]): Uint8Array {
  const body = [...payload, ...children.flatMap((child) => [...child])];
  const out = new Uint8Array(6 + body.length);
  const view = new DataView(out.buffer);
  view.setUint16(0, id, true);
  view.setUint32(2, out.length, true);
  out.set(body, 6);
  return out;
}
const cstr = (text: string) => [...[...text].map((ch) => ch.charCodeAt(0) & 0xff), 0];
const u16 = (...values: number[]) => values.flatMap((value) => [value & 0xff, value >> 8]);
const f32 = (...values: number[]) => [...new Uint8Array(new Float32Array(values).buffer)];

/** One triangle spanning `size` on X and Y (Max's), on a material named `material`. */
function threeDs(material: string, texture: string, size: number): Uint8Array {
  return chunk(0x4d4d, [], chunk(0x3d3d, [],
    chunk(0xafff, [], chunk(0xa000, cstr(material)), chunk(0xa200, [], chunk(0xa300, cstr(texture)))),
    chunk(0x4000, cstr('TERRAIN'),
      chunk(0x4100, [],
        chunk(0x4110, [...u16(3), ...f32(-size, -size, 0, size, -size, 0, 0, size, size)]),
        chunk(0x4120, [...u16(1), ...u16(0, 1, 2, 0)],
          chunk(0x4130, [...cstr(material), ...u16(1), ...u16(0)]))))));
}

let root: string;
let exported: string;
let assets: string;

async function write(file: string, bytes: Uint8Array | string = 'x'): Promise<string> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, bytes);
  return file;
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'world-mesh-'));
  exported = path.join(root, 'blender');
  assets = path.join(root, 'gmbt', 'mod');
  await fs.mkdir(assets, { recursive: true });
});

const CURRENT: [number, number, number, number, number, number] = [-1000, -1000, -1000, 1000, 1000, 1000];

describe('planWorldMeshHandoff', () => {
  it('checks every part, then plans each into the asset folder\'s Meshes beside its textures', async () => {
    const west = await write(path.join(exported, 'WEST.3DS'), threeDs('GROUND', 'NW_GROUND.TGA', 1000));
    await write(path.join(exported, 'NW_GROUND.TGA'));
    const east = await write(path.join(exported, 'EAST.3DS'), threeDs('P:CAVE_', 'NW_ROCK.TGA', 1000));

    const handoff = await planWorldMeshHandoff([west, east], [assets], CURRENT);

    expect(handoff.files).toEqual(['WEST.3DS', 'EAST.3DS']);
    expect(handoff.report).toMatchObject({ objects: 2, triangles: 2, portalMaterials: 1, findings: [] });
    expect(handoff.plans.flatMap((plan) => plan.copies.map((copy) => path.relative(assets, copy.to)))).toEqual([
      path.join('Meshes', 'WEST.3DS'),
      path.join('Textures', 'NW_GROUND.TGA'),
      path.join('Meshes', 'EAST.3DS'),
    ]);
    expect(handoff.missingTextures).toEqual(['NW_ROCK.TGA']);
  });

  it('reports what would fail silently in Spacer, without refusing it', async () => {
    const world = await write(path.join(exported, 'WORLD.3DS'), threeDs('P:_', 'NW_GROUND.TGA', 10));
    const handoff = await planWorldMeshHandoff([world], [assets], CURRENT);
    expect(handoff.report.findings.map((finding) => finding.kind)).toEqual(['portal-material-malformed', 'scale-mismatch']);
    expect(handoff.plans).toHaveLength(1);
  });

  it('refuses a file that is not a readable .3DS, naming it', async () => {
    const broken = await write(path.join(exported, 'BROKEN.3DS'), 'not a mesh');
    await expect(planWorldMeshHandoff([broken], [assets], CURRENT)).rejects.toThrow(/BROKEN\.3DS/);
  });

  it('refuses two parts of the same name: the VFS keeps one file per name', async () => {
    const a = await write(path.join(exported, 'a', 'PART.3DS'), threeDs('GROUND', 'G.TGA', 1000));
    const b = await write(path.join(exported, 'b', 'part.3ds'), threeDs('GROUND', 'G.TGA', 1000));
    await expect(planWorldMeshHandoff([a, b], [assets], CURRENT)).rejects.toThrow(/PART\.3DS/i);
  });
});
