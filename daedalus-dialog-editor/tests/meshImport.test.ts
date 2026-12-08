import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyMeshImport, planMeshImport } from '../src/main/services/meshImport';

/**
 * "Replace mesh…" (#419, architecture/level-editor.md §9): a `.3DS` picked on disk is
 * copied into the GMBT project's asset folder — the last one in mount order,
 * where it wins — beside the textures it names, so `gmbt compile --full` turns
 * it into what the VFS mounts. Real files in a temp folder: the plan is about
 * which file lands where, and a mocked fs would only restate the code.
 */

/** One 3DS chunk, as `zen-world/test/threeDs.test.ts` builds them. */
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

/** A one-triangle `.3DS` per texture, each on its own material. */
function threeDs(...textures: string[]): Uint8Array {
  const materials = textures.map((texture, at) => chunk(0xafff, [],
    chunk(0xa000, cstr(`M${at}`)),
    chunk(0xa200, [], chunk(0xa300, cstr(texture)))));
  const objects = textures.map((_, at) => chunk(0x4000, cstr(`O${at}`),
    chunk(0x4100, [],
      chunk(0x4110, [...u16(3), ...f32(0, 0, 0, 100, 0, 0, 0, 100, 0)]),
      chunk(0x4120, [...u16(1), ...u16(0, 1, 2, 0)],
        chunk(0x4130, [...cstr(`M${at}`), ...u16(1), ...u16(0)])))));
  return chunk(0x4d4d, [], chunk(0x3d3d, [], ...materials, ...objects));
}

let root: string;
let downloads: string;
let mdk: string;
let mod: string;

async function write(file: string, bytes: Uint8Array | string = 'x'): Promise<string> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, bytes);
  return file;
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'mesh-import-'));
  downloads = path.join(root, 'blender');
  mdk = path.join(root, 'gmbt', 'mdk');
  mod = path.join(root, 'gmbt', 'assets');
  await fs.mkdir(mdk, { recursive: true });
  await fs.mkdir(mod, { recursive: true });
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('planMeshImport', () => {
  it('copies the mesh into the last asset folder, with the textures found beside it', async () => {
    const mesh = await write(path.join(downloads, 'nw_crate.3ds'), threeDs('NW_CRATE_WOOD.TGA', 'C:\\work\\NW_NAILS.tga'));
    await write(path.join(downloads, 'nw_crate_wood.tga'));
    await write(path.join(downloads, 'NW_NAILS.TGA'));

    const plan = await planMeshImport(mesh, [mdk, mod]);

    // The name a VOB carries is the bare upper-cased source name, as retail
    // stores it (`NW_CRATE.3DS`), not the compiled `.MRM`.
    expect(plan.visual).toBe('NW_CRATE.3DS');
    expect(plan.assetDir).toBe(mod);
    expect(plan.copies).toEqual([
      { from: mesh, to: path.join(mod, 'Meshes', 'nw_crate.3ds'), replaces: false },
      { from: path.join(downloads, 'nw_crate_wood.tga'), to: path.join(mod, 'Textures', 'nw_crate_wood.tga'), replaces: false },
      // A texture path written by the exporter is reduced to its file name:
      // the engine looks textures up by name, and a `..` must not steer a copy.
      { from: path.join(downloads, 'NW_NAILS.TGA'), to: path.join(mod, 'Textures', 'NW_NAILS.TGA'), replaces: false },
    ]);
    expect(plan.missingTextures).toEqual([]);
  });

  it('replaces a same-named file where the asset folder already keeps it', async () => {
    // The VFS is one namespace by file name, so a second copy under another
    // subfolder would leave two files answering for one name.
    const kept = await write(path.join(mod, 'Meshes', 'Props', 'NW_CRATE.3DS'));
    const keptTexture = await write(path.join(mod, 'Textures', 'Wood', 'NW_CRATE_WOOD.TGA'));
    const mesh = await write(path.join(downloads, 'nw_crate.3ds'), threeDs('NW_CRATE_WOOD.TGA'));
    await write(path.join(downloads, 'NW_CRATE_WOOD.TGA'));

    const plan = await planMeshImport(mesh, [mdk, mod]);

    expect(plan.copies.map(({ to, replaces }) => ({ to, replaces }))).toEqual([
      { to: kept, replaces: true },
      { to: keptTexture, replaces: true },
    ]);
  });

  it('leaves a shared asset folder earlier in the mount order alone', async () => {
    // The mdk carries the retail crate; the mod's own folder mounts later and
    // wins, so that is where the replacement goes.
    await write(path.join(mdk, 'Meshes', 'NW_CRATE.3DS'));
    const mesh = await write(path.join(downloads, 'NW_CRATE.3DS'), threeDs('NW_CRATE_WOOD.TGA'));

    const plan = await planMeshImport(mesh, [mdk, mod]);

    expect(plan.copies[0]).toEqual({ from: mesh, to: path.join(mod, 'Meshes', 'NW_CRATE.3DS'), replaces: false });
  });

  it('names a texture it could not find beside the mesh, and copies nothing for it', async () => {
    // Most textures a re-export names are retail's, already mounted.
    const mesh = await write(path.join(downloads, 'NW_CRATE.3DS'), threeDs('NW_RETAIL_WOOD.TGA', 'NW_RETAIL_WOOD.TGA'));

    const plan = await planMeshImport(mesh, [mod]);

    expect(plan.copies).toHaveLength(1);
    expect(plan.missingTextures).toEqual(['NW_RETAIL_WOOD.TGA']);
  });

  it('copies nothing when the picked file already is the one in the asset folder', async () => {
    const mesh = await write(path.join(mod, 'Meshes', 'NW_CRATE.3DS'), threeDs('NW_CRATE_WOOD.TGA'));
    await write(path.join(mod, 'Meshes', 'NW_CRATE_WOOD.TGA'));

    const plan = await planMeshImport(mesh, [mod]);

    expect(plan.copies.map(({ to }) => to)).toEqual([path.join(mod, 'Textures', 'NW_CRATE_WOOD.TGA')]);
  });

  it('refuses a file that is not a .3DS, or not a readable one', async () => {
    const asc = await write(path.join(downloads, 'NW_CRATE.ASC'), 'not a mesh');
    const broken = await write(path.join(downloads, 'NW_CRATE.3DS'), 'not a mesh');

    await expect(planMeshImport(asc, [mod])).rejects.toThrow(/\.3DS/);
    await expect(planMeshImport(broken, [mod])).rejects.toThrow(/not a readable \.3DS/);
  });

  it('refuses a GMBT project that names no asset folder', async () => {
    const mesh = await write(path.join(downloads, 'NW_CRATE.3DS'), threeDs('A.TGA'));
    await expect(planMeshImport(mesh, [])).rejects.toThrow(/asset folder/);
  });
});

describe('applyMeshImport', () => {
  it('writes every planned copy, creating the folders it needs', async () => {
    const mesh = await write(path.join(downloads, 'NW_CRATE.3DS'), threeDs('NW_CRATE_WOOD.TGA'));
    await write(path.join(downloads, 'NW_CRATE_WOOD.TGA'), 'texture');

    await applyMeshImport(await planMeshImport(mesh, [mod]));

    expect(await fs.readFile(path.join(mod, 'Meshes', 'NW_CRATE.3DS'))).toEqual(await fs.readFile(mesh));
    expect(await fs.readFile(path.join(mod, 'Textures', 'NW_CRATE_WOOD.TGA'), 'utf8')).toBe('texture');
  });
});
