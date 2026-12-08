import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parse3ds } from 'zen-world';

/**
 * "Replace mesh…" (#419, architecture/level-editor.md §9): the import half — a `.3DS`
 * picked on disk, copied into the GMBT project's asset folder so that
 * `gmbt compile --full` turns it into what the VFS mounts.
 *
 * **Only into the GMBT project's own asset folders** (maintainer, 2026-12-08):
 * never a configured asset source the project does not own, and never the
 * install. Of those, the **last in mount order**, because a later folder wins
 * — a shared tree mounted earlier (a whole `mdk/`, environment-hazards.md) is
 * left alone, and the copy still overrides what it holds.
 *
 * The VFS is one namespace by file name, so a name the folder already keeps —
 * in any subfolder — is replaced where it is rather than duplicated beside it.
 * Textures the mesh names are copied when they lie beside it; the rest are
 * named back to the caller, because most of what a re-export names is
 * retail's and already mounted.
 */

export interface MeshImportCopy {
  from: string;
  to: string;
  /** A file of that name is already there, and this copy overwrites it. */
  replaces: boolean;
}

export interface MeshImportPlan {
  /** What a VOB is given: the bare upper-cased source name, as retail stores
   *  it (`NW_CRATE.3DS`) — the engine and `extractVisual` resolve it to the
   *  compiled `.MRM` themselves. */
  visual: string;
  /** The GMBT asset folder the copies land in. */
  assetDir: string;
  /** The mesh first, then its textures; a file already in place is not one. */
  copies: MeshImportCopy[];
  /** Textures the mesh names that were not found beside it, upper-cased. */
  missingTextures: string[];
}

/** A file's bare name out of whatever an exporter wrote — `C:\work\A.TGA` and
 *  `../A.TGA` are both `A.TGA`. Null for nothing usable. */
function bareName(name: string): string | null {
  const bare = name.split(/[\\/]/).pop()?.trim() ?? '';
  return bare === '' || bare === '.' || bare === '..' ? null : bare;
}

function samePath(a: string, b: string): boolean {
  const fold = (candidate: string) => {
    const resolved = path.resolve(candidate);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return fold(a) === fold(b);
}

/** The first file under `dir` (recursively) named `name`, case folded. */
async function findByName(dir: string, name: string): Promise<string | null> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const wanted = name.toUpperCase();
  const file = entries.find((entry) => entry.isFile() && entry.name.toUpperCase() === wanted);
  if (file !== undefined) return path.join(dir, file.name);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = await findByName(path.join(dir, entry.name), name);
    if (found !== null) return found;
  }
  return null;
}

/** Where `source` goes under `<assetDir>/<folder>`: over the file of the same
 *  name already kept there, else at the folder's top. */
async function destination(
  assetDir: string, folder: string, source: string,
): Promise<MeshImportCopy | null> {
  const base = path.join(assetDir, folder);
  const existing = await findByName(base, path.basename(source));
  if (existing !== null && samePath(existing, source)) return null;
  return existing !== null
    ? { from: source, to: existing, replaces: true }
    : { from: source, to: path.join(base, path.basename(source)), replaces: false };
}

export async function planMeshImport(
  meshFile: string, assetDirs: readonly string[],
): Promise<MeshImportPlan> {
  const name = path.basename(meshFile);
  if (path.extname(name).toUpperCase() !== '.3DS') {
    throw new Error(`${name} is not a .3DS — only a 3D Studio mesh can be compiled into a VOB's visual`);
  }
  const assetDir = assetDirs[assetDirs.length - 1];
  if (assetDir === undefined) {
    throw new Error('The GMBT project names no asset folder that exists — add one under modFiles.assets in its .gmbt.yml');
  }

  const bytes = await fs.readFile(meshFile);
  const parsed = parse3ds(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    name.toUpperCase(),
  );
  if (parsed === null) throw new Error(`${name} is not a readable .3DS: it holds no mesh this editor can read`);

  const textures = [...new Set(parsed.chunks
    .map((chunk) => bareName(chunk.texture))
    .filter((texture): texture is string => texture !== null)
    .map((texture) => texture.toUpperCase()))];

  const besideDir = path.dirname(meshFile);
  const beside = new Map<string, string>();
  for (const entry of await fs.readdir(besideDir, { withFileTypes: true })) {
    if (entry.isFile()) beside.set(entry.name.toUpperCase(), path.join(besideDir, entry.name));
  }

  const copies: MeshImportCopy[] = [];
  const missingTextures: string[] = [];
  const meshCopy = await destination(assetDir, 'Meshes', meshFile);
  if (meshCopy !== null) copies.push(meshCopy);
  for (const texture of textures) {
    const source = beside.get(texture);
    if (source === undefined) {
      missingTextures.push(texture);
      continue;
    }
    const copy = await destination(assetDir, 'Textures', source);
    if (copy !== null) copies.push(copy);
  }
  return { visual: name.toUpperCase(), assetDir, copies, missingTextures };
}

export async function applyMeshImport(plan: MeshImportPlan): Promise<void> {
  for (const { from, to } of plan.copies) {
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.copyFile(from, to);
  }
}
