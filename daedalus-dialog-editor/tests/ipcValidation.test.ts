/**
 * Tests for IPC payload shape assertions used at the main-process boundary.
 *
 * @jest-environment node
 */

import { describe, it, expect } from '@jest/globals';
import {
  assertModelShape,
  assertDialogName,
  assertParseSourcePayload,
  assertNpcApplyEditsRequest,
  assertIndexFileRequest,
  assertOutputUnitLines,
  assertExternalUrl,
  assertCodeGenerationSettings,
  assertValidationOptions,
  assertFilePath,
  assertSaveFileOptions,
  assertOpenWorldRequest,
  assertTextureRequest,
  assertVisualRequest,
  assertVisualsRequest,
  assertNpcBodyRequest,
  assertWorldMeshCheckRequest,
  assertThumbnailGetRequest,
  assertThumbnailPutRequest,
  THUMBNAIL_DATA_URL_MAX,
  assertAssetCatalogGetRequest,
  assertAssetCatalogSaveRequest,
  assertVobPropsRequest,
  assertApplyOpsRequest,
  assertVobFoldersGetRequest,
  assertVobFoldersSaveRequest,
  assertAppendInsertNpcRequest,
  assertAssetSourcesPayload,
  assertOptionalFolderPath,
  sanitizeRendererErrorPayload,
  RENDERER_ERROR_MESSAGE_MAX,
  RENDERER_ERROR_STACK_MAX,
  assertAssetResolveRequest,
  ASSET_RESOLVE_MAX,
  assertAssetListRequest,
  assertAssetSearchRequest,
  assertVisualBoundsRequest,
  guardIpc,
} from '../src/main/ipcValidation';
import { PathValidationError } from '../src/main/services/PathValidationService';

describe('project config IPC payloads', () => {
  it('accepts asset source string arrays and an optional folder path', () => {
    expect(() => assertAssetSourcesPayload(['.', 'C:/Gothic'])).not.toThrow();
    expect(() => assertOptionalFolderPath(undefined)).not.toThrow();
    expect(() => assertOptionalFolderPath('C:/Gothic')).not.toThrow();
  });

  it('rejects malformed asset source arrays', () => {
    const sparse = new Array(2);
    sparse[0] = '.';
    for (const bad of [undefined, null, {}, '.', ['.', 7], sparse, ['.', ''], ['.', 'bad\0path'], ['.', 'bad\npath']]) {
      expect(() => assertAssetSourcesPayload(bad)).toThrow(/assetSources/);
    }
  });

  it('bounds asset source count and configured string length', () => {
    expect(() => assertAssetSourcesPayload(['.', ...Array(128).fill('assets')])).toThrow(/assetSources/);
    expect(() => assertAssetSourcesPayload(['.', 'x'.repeat(4097)])).toThrow(/assetSources/);
  });

  it('rejects a malformed optional folder path', () => {
    for (const bad of [null, 7, {}, '', 'C:/Gothic\n']) {
      expect(() => assertOptionalFolderPath(bad)).toThrow(/folder path/);
    }
  });
});

describe('assertModelShape', () => {
  it('rejects null', () => {
    expect(() => assertModelShape(null)).toThrow(/model payload/i);
  });

  it('rejects a string', () => {
    expect(() => assertModelShape('string')).toThrow(/model payload/i);
  });

  it('rejects an array', () => {
    expect(() => assertModelShape([])).toThrow(/model payload/i);
  });

  it('rejects a model whose dialogs field is not an object', () => {
    expect(() => assertModelShape({ dialogs: 42 })).toThrow(/dialogs/i);
  });

  it('rejects a model whose functions field is not an object', () => {
    expect(() => assertModelShape({ functions: 'nope' })).toThrow(/functions/i);
  });

  it('accepts a plain object model', () => {
    expect(() => assertModelShape({})).not.toThrow();
    expect(() => assertModelShape({ dialogs: {}, functions: {} })).not.toThrow();
  });

  // The narrowing exists so the compiler can enforce that this ran: a handler
  // that skips it can no longer pass its payload to codegen or validation.
  it('narrows a valid payload to the shared model type', () => {
    const payload: unknown = {
      dialogs: { DIA_Test: { name: 'DIA_Test', parent: 'C_INFO', properties: {} } },
      functions: {},
    };
    assertModelShape(payload);
    // Reaches a field of SemanticModel without a cast — the point of the assert.
    expect(payload.dialogs.DIA_Test.name).toBe('DIA_Test');
  });
});

describe('assertCodeGenerationSettings', () => {
  it('accepts the settings object the generator reads', () => {
    expect(() => assertCodeGenerationSettings({ indentChar: '\t', includeComments: true })).not.toThrow();
  });

  it('refuses a missing settings payload and a non-object', () => {
    // `generator:generateCode` used to type this `any` and dereference it, so a
    // payload missing `settings` failed deep inside codegen instead of here.
    for (const bad of [undefined, null, [], 'x', 42]) {
      expect(() => assertCodeGenerationSettings(bad)).toThrow(/settings/i);
    }
  });
});

describe('assertValidationOptions', () => {
  it('accepts absent options and a plain object', () => {
    expect(() => assertValidationOptions(undefined)).not.toThrow();
    expect(() => assertValidationOptions({ existingDialogs: ['DIA_X'] })).not.toThrow();
  });

  it('refuses a non-object', () => {
    for (const bad of [null, [], 'x', 42]) {
      expect(() => assertValidationOptions(bad)).toThrow(/options/i);
    }
  });
});

describe('assertFilePath', () => {
  it('accepts a non-empty path', () => {
    expect(() => assertFilePath('C:/mod/DIA_Test.d')).not.toThrow();
  });

  it('refuses anything else', () => {
    for (const bad of [undefined, null, 42, '', '   ', ['C:/a.d']]) {
      expect(() => assertFilePath(bad)).toThrow(/file path/i);
    }
  });
});

describe('assertDialogName', () => {
  it('rejects a non-string name', () => {
    expect(() => assertDialogName(42)).toThrow(/dialog name/i);
    expect(() => assertDialogName(undefined)).toThrow(/dialog name/i);
  });

  it('accepts a string name', () => {
    expect(() => assertDialogName('DIA_Test')).not.toThrow();
  });
});

describe('assertParseSourcePayload', () => {
  it('parseSource rejects a non-string payload', () => {
    expect(() => assertParseSourcePayload(42)).toThrow(/source/i);
    expect(() => assertParseSourcePayload(undefined)).toThrow(/source/i);
    expect(() => assertParseSourcePayload({ sourceCode: 'func void x() {};' })).toThrow(/source/i);
    expect(() => assertParseSourcePayload(['func void x() {};'])).toThrow(/source/i);
  });

  it('accepts a string, including the empty one', () => {
    expect(() => assertParseSourcePayload('func void x() {};')).not.toThrow();
    expect(() => assertParseSourcePayload('')).not.toThrow();
  });
});

describe('assertExternalUrl', () => {
  it('rejects a non-https URL', () => {
    expect(() => assertExternalUrl('http://github.com/x/releases')).toThrow(/https/);
    expect(() => assertExternalUrl('file:///C:/Windows/System32/calc.exe')).toThrow(/https/);
    expect(() => assertExternalUrl('javascript:alert(1)')).toThrow(/https/);
    expect(() => assertExternalUrl('github.com/x/releases')).toThrow(/https/);
    expect(() => assertExternalUrl('')).toThrow(/https/);
    expect(() => assertExternalUrl(42)).toThrow(/https/);
    expect(() => assertExternalUrl({ href: 'https://github.com' })).toThrow(/https/);
  });

  it('accepts an https URL', () => {
    expect(() => assertExternalUrl('https://github.com/x/releases/tag/v1')).not.toThrow();
  });
});

describe('assertSaveFileOptions', () => {
  it('accepts undefined', () => {
    expect(() => assertSaveFileOptions(undefined)).not.toThrow();
  });

  it('accepts known boolean options', () => {
    expect(() =>
      assertSaveFileOptions({ skipValidation: true, forceOnErrors: false, overwriteExternal: true })
    ).not.toThrow();
  });

  it('rejects an unknown key', () => {
    expect(() => assertSaveFileOptions({ evil: true })).toThrow(/option/i);
  });

  it('accepts a string expectedVersion and rejects any other type', () => {
    expect(() => assertSaveFileOptions({ expectedVersion: '1700000000000:42:7' })).not.toThrow();
    expect(() => assertSaveFileOptions({ expectedVersion: 42 })).toThrow(/expectedVersion/);
  });

  it('accepts known keys with undefined values (structured clone keeps them)', () => {
    // fileStore.saveFile sends { forceOnErrors: options?.forceOnErrors, ... },
    // so absent flags arrive as keys with undefined values over IPC. They must
    // be treated as "not set", not rejected — rejecting them broke every
    // manual save in the real app (caught by window-close-guard.spec.ts).
    expect(() =>
      assertSaveFileOptions({ forceOnErrors: undefined, overwriteExternal: undefined })
    ).not.toThrow();
    expect(() =>
      assertSaveFileOptions({ forceOnErrors: undefined, overwriteExternal: true })
    ).not.toThrow();
  });

  it('rejects a non-boolean value for a known key', () => {
    expect(() => assertSaveFileOptions({ skipValidation: 'yes' })).toThrow(/option/i);
  });

  it('accepts a well-formed existingVoiceIds map (and undefined)', () => {
    expect(() =>
      assertSaveFileOptions({
        existingVoiceIds: {
          DIA_ALRIK_HALLO_15_00: [{ filePath: '/mod/DIA_Alrik.d', functionName: 'DIA_Alrik_Hallo_Info' }]
        }
      })
    ).not.toThrow();
    expect(() => assertSaveFileOptions({ existingVoiceIds: undefined })).not.toThrow();
  });

  it('rejects a malformed existingVoiceIds value', () => {
    expect(() => assertSaveFileOptions({ existingVoiceIds: true })).toThrow(/existingVoiceIds/i);
    expect(() =>
      assertSaveFileOptions({ existingVoiceIds: { DIA_X_15_00: [{ filePath: 42 }] } })
    ).toThrow(/existingVoiceIds/i);
  });

  it('rejects a non-object', () => {
    expect(() => assertSaveFileOptions('x')).toThrow(/option/i);
  });
});

describe('sanitizeRendererErrorPayload', () => {
  it('accepts a well-formed payload with message only', () => {
    expect(sanitizeRendererErrorPayload({ message: 'boom' })).toEqual({ message: 'boom' });
  });

  it('accepts a well-formed payload with message and stack', () => {
    expect(sanitizeRendererErrorPayload({ message: 'boom', stack: 'at foo' })).toEqual({
      message: 'boom',
      stack: 'at foo',
    });
  });

  it('drops a non-object payload', () => {
    expect(sanitizeRendererErrorPayload('boom')).toBeNull();
    expect(sanitizeRendererErrorPayload(null)).toBeNull();
    expect(sanitizeRendererErrorPayload(42)).toBeNull();
    expect(sanitizeRendererErrorPayload([])).toBeNull();
  });

  it('drops a payload whose message is not a string', () => {
    expect(sanitizeRendererErrorPayload({ message: 42 })).toBeNull();
    expect(sanitizeRendererErrorPayload({ message: { nested: true } })).toBeNull();
    expect(sanitizeRendererErrorPayload({})).toBeNull();
  });

  it('drops a payload with an empty message', () => {
    expect(sanitizeRendererErrorPayload({ message: '' })).toBeNull();
  });

  it('drops a payload whose message exceeds the cap', () => {
    const oversized = 'x'.repeat(RENDERER_ERROR_MESSAGE_MAX + 1);
    expect(sanitizeRendererErrorPayload({ message: oversized })).toBeNull();
  });

  it('accepts a message exactly at the cap', () => {
    const atCap = 'x'.repeat(RENDERER_ERROR_MESSAGE_MAX);
    expect(sanitizeRendererErrorPayload({ message: atCap })).toEqual({ message: atCap });
  });

  it('drops a payload whose stack is not a string', () => {
    expect(sanitizeRendererErrorPayload({ message: 'boom', stack: 42 })).toBeNull();
  });

  it('drops a payload whose stack exceeds the cap', () => {
    const oversized = 'y'.repeat(RENDERER_ERROR_STACK_MAX + 1);
    expect(sanitizeRendererErrorPayload({ message: 'boom', stack: oversized })).toBeNull();
  });
});

describe('assertOpenWorldRequest', () => {
  const valid = {
    worldPath: 'C:/Gothic II/_work/Data/Worlds/NewWorld/NewWorld.zen',
    gameVersion: 'g2',
    projectFilePath: 'C:/Projects/demo/demo.gothicproject.json',
  };

  it('accepts a well-formed request', () => {
    expect(() => assertOpenWorldRequest(valid)).not.toThrow();
  });

  it('rejects a game version that is not one of the three targets', () => {
    // The target version is explicit and never guessed (level-editor.md §9) —
    // `World::save` takes it as a mandatory parameter, so a wrong one here is
    // a wrong file later.
    expect(() => assertOpenWorldRequest({ ...valid, gameVersion: 'g3' })).toThrow(/gameVersion/);
    expect(() => assertOpenWorldRequest({ ...valid, gameVersion: undefined })).toThrow(/gameVersion/);
  });

  it('rejects a non-string world path', () => {
    expect(() => assertOpenWorldRequest({ ...valid, worldPath: 42 })).toThrow(/worldPath/);
  });

  it('rejects a missing project configuration identity', () => {
    expect(() => assertOpenWorldRequest({ ...valid, projectFilePath: '' })).toThrow(/projectFilePath/);
    expect(() => assertOpenWorldRequest({ ...valid, projectFilePath: 7 })).toThrow(/projectFilePath/);
  });

  it('accepts a project identity without renderer-supplied mounts', () => {
    expect(() => assertOpenWorldRequest(valid)).not.toThrow();
  });

  it('rejects a non-object payload', () => {
    expect(() => assertOpenWorldRequest(null)).toThrow();
    expect(() => assertOpenWorldRequest([valid])).toThrow();
  });
});

describe('assertTextureRequest', () => {
  it('accepts a name and a positive size', () => {
    expect(() => assertTextureRequest({ name: 'NW_WOOD.TGA', maxSize: 256 })).not.toThrow();
  });

  it('rejects a non-string name', () => {
    expect(() => assertTextureRequest({ name: 42, maxSize: 256 })).toThrow(/texture name/i);
  });

  it('rejects a size that is not a positive integer', () => {
    // maxSize picks a mipmap level in a loop; a zero, a negative or a NaN
    // makes that loop's exit condition meaningless.
    for (const bad of [0, -1, 1.5, NaN, Infinity, '256']) {
      expect(() => assertTextureRequest({ name: 'NW_WOOD.TGA', maxSize: bad })).toThrow(/maxSize/);
    }
  });
});

describe('assertVisualsRequest', () => {
  it('accepts nothing — a cold open — or the names the renderer already draws', () => {
    expect(() => assertVisualsRequest(undefined)).not.toThrow();
    expect(() => assertVisualsRequest({ have: [] })).not.toThrow();
    expect(() => assertVisualsRequest({ have: ['NW_CRATE.3DS', 'BARREL.3DS'] })).not.toThrow();
  });

  it('rejects a list that is not a list of names', () => {
    // Each name only ever decides what is left *out* of the answer, so a wrong
    // one costs a missing mesh — but the shape is still the whole boundary.
    for (const bad of [{ have: 'NW_CRATE.3DS' }, { have: [42] }, { have: null }, 'x', []]) {
      expect(() => assertVisualsRequest(bad)).toThrow(/visuals request/i);
    }
  });

  it('accepts the visual to draw an item as, and only as two parallel lists', () => {
    // #424: the resolved item visuals. A draw-time override and never a write,
    // but a mismatch between the two lists is a VOB drawn as another's mesh.
    expect(() => assertVisualsRequest({
      have: [], visualOverrides: { vobs: [3, 209], visuals: ['ItPl_Blueplant.3DS', 'ItFo_Apple.3DS'] },
    })).not.toThrow();
    expect(() => assertVisualsRequest({ have: [], visualOverrides: { vobs: [], visuals: [] } }))
      .not.toThrow();

    for (const bad of [
      { vobs: [3], visuals: [] },
      { vobs: [], visuals: ['ItFo_Apple.3DS'] },
      { vobs: ['3'], visuals: ['ItFo_Apple.3DS'] },
      { vobs: [-1], visuals: ['ItFo_Apple.3DS'] },
      { vobs: [1.5], visuals: ['ItFo_Apple.3DS'] },
      { vobs: [3], visuals: [42] },
      { vobs: [3] },
    ]) {
      expect(() => assertVisualsRequest({ have: [], visualOverrides: bad }))
        .toThrow(/visualOverrides/);
    }
  });
});

describe('assertVisualRequest', () => {
  it('accepts a name inside the mounted namespace', () => {
    expect(() => assertVisualRequest({ name: 'NW_CRATE.MRM' })).not.toThrow();
  });

  it('rejects anything that is not a non-empty string name', () => {
    // The name is resolved by the VFS and never reaches the disk, so the shape
    // assertion is the whole boundary — which is exactly why it has to exist.
    for (const bad of ['', 42, null, undefined, ['NW_CRATE.MRM']]) {
      expect(() => assertVisualRequest({ name: bad })).toThrow(/visual name/i);
    }
    expect(() => assertVisualRequest('NW_CRATE.MRM')).toThrow(/plain object/i);
  });
});

describe('the mounted-namespace requests the asset browser and the bounds read make', () => {
  // Each name is resolved by the VFS and never reaches the disk, so the shape
  // is the whole boundary. They are asserted rather than defaulted: a request
  // without a path used to list the namespace root, which is a read nobody
  // asked for rather than a refusal.
  it('accepts a path, a query and a name', () => {
    expect(() => assertAssetListRequest({ path: '/' })).not.toThrow();
    expect(() => assertAssetListRequest({ path: '/Meshes' })).not.toThrow();
    expect(() => assertAssetSearchRequest({ query: 'crate' })).not.toThrow();
    expect(() => assertVisualBoundsRequest({ name: 'NW_CRATE.MRM' })).not.toThrow();
  });

  it('rejects anything but a non-empty path', () => {
    for (const bad of [undefined, {}, { path: '' }, { path: 42 }, { path: null }, '/']) {
      expect(() => assertAssetListRequest(bad)).toThrow(/asset list request/i);
    }
  });

  it('rejects anything but a non-empty query', () => {
    // An empty needle means "walk the whole install", the one thing this call
    // must not do.
    for (const bad of [undefined, {}, { query: '' }, { query: '   ' }, { query: 7 }]) {
      expect(() => assertAssetSearchRequest(bad)).toThrow(/asset search request/i);
    }
  });

  it('rejects anything but a non-empty visual name', () => {
    for (const bad of [undefined, {}, { name: '' }, { name: '  ' }, { name: 7 }]) {
      expect(() => assertVisualBoundsRequest(bad)).toThrow(/visual bounds request/i);
    }
  });
});

describe('guardIpc', () => {
  const quiet = () => jest.spyOn(console, 'error').mockImplementation(() => undefined);

  it('answers with what the handler answered, and logs nothing', async () => {
    const log = quiet();
    try {
      await expect(guardIpc('file:read', 'Failed to read file', async () => 'content'))
        .resolves.toBe('content');
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it('re-throws a path refusal unlabelled, because that sentence is the refusal', async () => {
    const log = quiet();
    const refusal = new PathValidationError(
      'Path validation failed: nope', '/etc/passwd', 'not_within_allowed_directories',
    );
    try {
      await expect(guardIpc('file:read', 'Failed to read file', async () => { throw refusal; }))
        .rejects.toThrow('Path validation failed: nope');
      await expect(guardIpc('file:read', 'Failed to read file', async () => { throw refusal; }))
        .rejects.not.toThrow(/Failed to read file/);
      expect(log).toHaveBeenCalledWith('[IPC] file:read - Path validation failed:', 'Path validation failed: nope');
    } finally {
      log.mockRestore();
    }
  });

  it('labels every other failure, and logs the original object', async () => {
    const log = quiet();
    try {
      await expect(guardIpc('file:read', 'Failed to read file', async () => { throw new Error('boom'); }))
        .rejects.toThrow('Failed to read file: boom');
      expect(log).toHaveBeenCalledWith('[IPC] file:read error:', expect.any(Error));
    } finally {
      log.mockRestore();
    }
  });

  it('passes the message through where the caller asked for verbatim', async () => {
    const log = quiet();
    try {
      // `world:save`: the binding's refusal is what a user acts on.
      await expect(guardIpc(
        'world:save', 'Failed to save the world',
        async () => { throw new Error('Only the binsafe writer path is verified'); },
        true,
      )).rejects.toThrow('Only the binsafe writer path is verified');

      // Nothing to pass through: the label is all there is.
      await expect(guardIpc('world:save', 'Failed to save the world', async () => { throw 'weird'; }, true))
        .rejects.toThrow('Failed to save the world');
    } finally {
      log.mockRestore();
    }
  });
});

describe('assertNpcBodyRequest', () => {
  const GOOD = {
    model: 'HUMANS.MDS', body: 'hum_body_Naked0', bodyTexture: 1, skinColor: 0,
    head: 'Hum_Head_Bald', headTexture: 12, teethTexture: 0, scale: [1, 1, 1],
  };

  it('accepts what resolveNpcVisual produces', () => {
    expect(() => assertNpcBodyRequest(GOOD)).not.toThrow();
    expect(() => assertNpcBodyRequest({
      ...GOOD, weapons: [{ visual: 'ItMw_1h_Sword_01.3DS', slot: 'ZS_SWORD' }, { visual: 'ItRw_Bow_L_01.mms', slot: 'ZS_BOW' }],
    })).not.toThrow();
  });

  it('rejects an empty name, a non-integer variant and a scale that is not three finite numbers', () => {
    expect(() => assertNpcBodyRequest({ ...GOOD, head: '' })).toThrow(/head/);
    expect(() => assertNpcBodyRequest({ ...GOOD, model: 7 })).toThrow(/model/);
    expect(() => assertNpcBodyRequest({ ...GOOD, bodyTexture: 1.5 })).toThrow(/bodyTexture/);
    expect(() => assertNpcBodyRequest({ ...GOOD, skinColor: '0' })).toThrow(/skinColor/);
    expect(() => assertNpcBodyRequest({ ...GOOD, scale: [1, 1] })).toThrow(/scale/);
    expect(() => assertNpcBodyRequest({ ...GOOD, scale: [1, 1, Infinity] })).toThrow(/scale/);
    expect(() => assertNpcBodyRequest({ ...GOOD, fatness: Infinity })).toThrow(/fatness/);
    expect(() => assertNpcBodyRequest({ ...GOOD, weapons: 'ItMw.3DS' })).toThrow(/weapons/);
    expect(() => assertNpcBodyRequest({ ...GOOD, weapons: [{ visual: '', slot: 'ZS_SWORD' }] })).toThrow(/weapon/);
    expect(() => assertNpcBodyRequest({ ...GOOD, weapons: [{ visual: 'ItMw.3DS', slot: 'BIP01 R HAND' }] })).toThrow(/slot/);
    expect(() => assertNpcBodyRequest({
      ...GOOD, weapons: Array.from({ length: 5 }, () => ({ visual: 'ItMw.3DS', slot: 'ZS_SWORD' })),
    })).toThrow(/weapons/);
    expect(() => assertNpcBodyRequest('HUMANS.MDS')).toThrow(/plain object/);
  });
});

// #294: whether a listing's source files have compiled halves, asked in one
// call per listing. Resolved inside the mounted namespace, never on disk.
describe('assertAssetResolveRequest', () => {
  it('accepts a list of names, empty included', () => {
    expect(() => assertAssetResolveRequest({ names: ['KM_VOB_BIG_BUSH_01.3DS', 'NW_WOOD.TGA'] })).not.toThrow();
    expect(() => assertAssetResolveRequest({ names: [] })).not.toThrow();
  });

  it('rejects anything but an array of non-empty strings, and more than one listing asks for', () => {
    for (const bad of [undefined, 'X.3DS', [''], [42], [null]]) {
      expect(() => assertAssetResolveRequest({ names: bad })).toThrow(/asset resolve/i);
    }
    expect(() => assertAssetResolveRequest(['X.3DS'])).toThrow(/plain object/i);
    const many = Array.from({ length: ASSET_RESOLVE_MAX + 1 }, (_, at) => `X${at}.3DS`);
    expect(() => assertAssetResolveRequest({ names: many })).toThrow(/at most/i);
  });
});

describe('the asset catalog sidecar requests', () => {
  it('accepts a project file path, and a catalog for a write', () => {
    expect(() => assertAssetCatalogGetRequest({ projectFilePath: 'C:/mod/mymod.gothicproject.json' })).not.toThrow();
    expect(() => assertAssetCatalogSaveRequest({ projectFilePath: 'C:/mod/mymod.gothicproject.json', catalog: {} })).not.toThrow();
  });

  it('rejects a missing or empty project file path, and a write with no catalog', () => {
    expect(() => assertAssetCatalogGetRequest({ projectFilePath: '' })).toThrow(/projectFilePath/);
    expect(() => assertAssetCatalogGetRequest(null)).toThrow(/plain object/);
    expect(() => assertAssetCatalogSaveRequest({ projectFilePath: 'C:/mod/mymod.gothicproject.json' })).toThrow(/catalog/);
  });
});

describe('the thumbnail cache requests', () => {
  // A read is a name; a write is a key the main process minted and the PNG the
  // renderer drew. The bytes are checked again by the service (they go to
  // disk under a `.png` name); here the shape and a size ceiling are the
  // whole boundary, so a renderer cannot fill `userData` one call at a time.
  it('accepts a name for a read and a key with a PNG data URL for a write', () => {
    expect(() => assertThumbnailGetRequest({ name: 'NW_CRATE.MRM' })).not.toThrow();
    expect(() => assertThumbnailPutRequest({ key: 'a'.repeat(64), dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }))
      .not.toThrow();
  });

  it('rejects a read that is not a non-empty name', () => {
    for (const bad of ['', 42, null]) {
      expect(() => assertThumbnailGetRequest({ name: bad })).toThrow(/thumbnail name/i);
    }
  });

  it('rejects a write whose key is not one the service mints, or whose image is not a PNG data URL, or too big', () => {
    const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';
    expect(() => assertThumbnailPutRequest({ key: '../settings', dataUrl })).toThrow(/key/);
    expect(() => assertThumbnailPutRequest({ key: 'A'.repeat(64), dataUrl })).toThrow(/key/);
    expect(() => assertThumbnailPutRequest({ key: 'a'.repeat(64), dataUrl: 'data:image/jpeg;base64,AAAA' })).toThrow(/PNG/);
    expect(() => assertThumbnailPutRequest({ key: 'a'.repeat(64), dataUrl: `data:image/png;base64,${'A'.repeat(THUMBNAIL_DATA_URL_MAX)}` }))
      .toThrow(/too large/);
  });
});

describe('assertVobPropsRequest', () => {
  it('accepts a slot path', () => {
    expect(() => assertVobPropsRequest({ path: '0' })).not.toThrow();
    expect(() => assertVobPropsRequest({ path: '0/4/12' })).not.toThrow();
  });

  it('rejects anything that is not slot indices', () => {
    // A read, but the path is parsed in C++ and walks the VOB tree, so it is
    // held to the same shape the ops are rather than left to ParseIndexPath.
    for (const bad of ['', '/0', '0/', 'a', '0//1', '-1', 0, null, undefined, ['0']]) {
      expect(() => assertVobPropsRequest({ path: bad })).toThrow(/path/i);
    }
    expect(() => assertVobPropsRequest('0/4')).toThrow(/plain object/i);
  });
});

describe('assertVobFoldersGetRequest', () => {
  it('accepts a world path', () => {
    expect(() => assertVobFoldersGetRequest({ worldPath: 'C:/Gothic/NewWorld.zen' })).not.toThrow();
  });

  it('rejects anything that is not a non-empty string', () => {
    for (const bad of ['', '   ', null, 42, ['a'], undefined]) {
      expect(() => assertVobFoldersGetRequest({ worldPath: bad })).toThrow(/worldPath/);
    }
    expect(() => assertVobFoldersGetRequest(null)).toThrow();
    expect(() => assertVobFoldersGetRequest('C:/a.zen')).toThrow();
  });
});

describe('assertVobFoldersSaveRequest', () => {
  it('accepts a world path with a folders payload', () => {
    expect(() => assertVobFoldersSaveRequest({
      worldPath: 'C:/Gothic/NewWorld.zen',
      folders: { folders: [] },
    })).not.toThrow();
  });

  it('rejects the same worldPath shapes assertVobFoldersGetRequest does', () => {
    expect(() => assertVobFoldersSaveRequest({ folders: {} })).toThrow(/worldPath/);
    expect(() => assertVobFoldersSaveRequest(null)).toThrow();
  });

  it('rejects a request missing folders entirely', () => {
    expect(() => assertVobFoldersSaveRequest({ worldPath: 'C:/Gothic/NewWorld.zen' })).toThrow(/folders/);
  });

  it('does not itself validate the shape of folders — that is parseVobFolders\' job', () => {
    expect(() => assertVobFoldersSaveRequest({
      worldPath: 'C:/Gothic/NewWorld.zen',
      folders: 'not even an object',
    })).not.toThrow();
  });
});

describe('assertApplyOpsRequest', () => {
  const move = {
    op: 'MoveVob',
    vob: 3,
    path: '0/4',
    from: [10, 20, 30],
    to: [11, 20, 30],
  };

  it('accepts a well-formed batch', () => {
    expect(() => assertApplyOpsRequest({ ops: [move] })).not.toThrow();
  });

  it('accepts an empty batch', () => {
    // A drag that ended where it began sends nothing to move, and refusing it
    // here would make the caller special-case a no-op.
    expect(() => assertApplyOpsRequest({ ops: [] })).not.toThrow();
  });

  it('rejects an op it has never heard of', () => {
    // §7 lists reparent, set-prop, add and delete as ops to come. Until the
    // binding can apply one, naming it here is the difference between 'not
    // implemented' and a silently ignored edit.
    expect(() => assertApplyOpsRequest({ ops: [{ ...move, op: 'DeleteVob' }] })).toThrow(/DeleteVob/);
  });

  it('rejects an index path that is not slots separated by slashes', () => {
    // It goes straight to setVobPosition, which parses it in C++ and addresses
    // the VOB tree with it.
    for (const bad of ['', '/', '0//2', 'a/b', '0/2/', -1, null]) {
      expect(() => assertApplyOpsRequest({ ops: [{ ...move, path: bad }] })).toThrow(/path/);
    }
  });

  it('rejects positions that are not three finite numbers', () => {
    for (const bad of [[1, 2], [1, 2, 3, 4], [1, 2, 'x'], [1, 2, NaN], [1, 2, Infinity], null, '1,2,3']) {
      expect(() => assertApplyOpsRequest({ ops: [{ ...move, to: bad }] })).toThrow(/to/);
      expect(() => assertApplyOpsRequest({ ops: [{ ...move, from: bad }] })).toThrow(/from/);
    }
  });

  it('rejects a vob that is not a non-negative integer', () => {
    for (const bad of [-1, 1.5, '3', NaN]) {
      expect(() => assertApplyOpsRequest({ ops: [{ ...move, vob: bad }] })).toThrow(/vob/);
    }
  });

  it('rejects a payload that is not a batch at all', () => {
    expect(() => assertApplyOpsRequest(null)).toThrow();
    expect(() => assertApplyOpsRequest({ ops: move })).toThrow(/ops/);
    expect(() => assertApplyOpsRequest([move])).toThrow();
  });

  describe('a rotation', () => {
    const rotate = {
      op: 'RotateVob',
      vob: 3,
      path: '0/4',
      from: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      to: [0, 0, 1, 0, 1, 0, -1, 0, 0],
      fromBbox: [-1, -1, -1, 1, 1, 1],
      toBbox: [-2, -1, -1, 2, 1, 1],
    };

    it('is accepted, matrices and boxes and all', () => {
      expect(() => assertApplyOpsRequest({ ops: [rotate] })).not.toThrow();
    });

    it('is accepted with no boxes — an unresolved visual has none', () => {
      expect(() => assertApplyOpsRequest({
        ops: [{ ...rotate, fromBbox: null, toBbox: null }],
      })).not.toThrow();
    });

    it('mixes with moves in one batch', () => {
      expect(() => assertApplyOpsRequest({ ops: [move, rotate] })).not.toThrow();
    });

    it('rejects a matrix that is not nine finite numbers', () => {
      // It is handed to native code and read positionally: a short matrix would
      // leave uninitialized rows in a struct ZenKit does not zero.
      for (const bad of [[1, 2, 3], new Array(8).fill(0), new Array(10).fill(0),
        [...new Array(8).fill(0), NaN], null, '1,0,0']) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...rotate, to: bad }] })).toThrow(/to/);
        expect(() => assertApplyOpsRequest({ ops: [{ ...rotate, from: bad }] })).toThrow(/from/);
      }
    });

    it('rejects a box that is not six finite numbers, but takes null', () => {
      for (const bad of [[1, 2, 3], new Array(7).fill(0), [1, 2, 3, 4, 5, Infinity], '0']) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...rotate, toBbox: bad }] })).toThrow(/Bbox/);
        expect(() => assertApplyOpsRequest({ ops: [{ ...rotate, fromBbox: bad }] })).toThrow(/Bbox/);
      }
    });

    it('rejects a rotation carrying a position where a matrix belongs', () => {
      // The two ops share every other field name, so a `MoveVob` mislabelled as
      // a rotation is exactly the shape that would slip through a check that
      // only looked at `op`.
      expect(() => assertApplyOpsRequest({ ops: [{ ...rotate, to: [1, 2, 3] }] })).toThrow(/to/);
    });
  });

  describe('a property change', () => {
    const props = {
      op: 'SetVobProp',
      vob: 3,
      path: '0/4',
      from: { name: 'BARREL_01', showVisual: true },
      to: { name: 'BARREL_02', showVisual: false },
      fromBbox: null,
      toBbox: null,
    };

    it('is accepted, and mixes with a move in one batch', () => {
      expect(() => assertApplyOpsRequest({ ops: [props] })).not.toThrow();
      expect(() => assertApplyOpsRequest({ ops: [move, props] })).not.toThrow();
    });

    it('rejects a property the binding has never heard of', () => {
      // The props object is handed to C++ whole, where an unrecognised key is
      // refused rather than ignored — so refusing it here is what keeps a
      // mistyped key from being discovered at the bottom of a batch that has
      // already applied half of itself.
      for (const bad of [{ showvisual: true }, { position: [1, 2, 3] }, { scale: 2 }]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...props, from: bad, to: bad }],
        })).toThrow(/unknown property/);
      }
    });

    it('rejects a property whose value is the wrong type', () => {
      expect(() => assertApplyOpsRequest({
        ops: [{ ...props, from: { name: 1 }, to: { name: 2 } }],
      })).toThrow(/name/);
      expect(() => assertApplyOpsRequest({
        ops: [{ ...props, from: { showVisual: 'yes' }, to: { showVisual: 'no' } }],
      })).toThrow(/showVisual/);
    });

    it('takes the three base fields, bounded by the packed vob layout', () => {
      // `visualCamAlign` is two bits and `bias` five in the packed `zCVob`
      // layout, so a wider number is written truncated and reported as written.
      // 3 is one past `SpriteAlignment`'s three named values and is taken:
      // 7 retail VOBs hold it, and the inverse of an edit on one writes it back.
      expect(() => assertApplyOpsRequest({
        ops: [{
          ...props,
          from: { presetName: 'FIRE_STAT', visualCamAlign: 3, bias: 0 },
          to: { presetName: '', visualCamAlign: 1, bias: 31 },
        }],
      })).not.toThrow();

      for (const bad of [32, -1, 1.5, '2', null]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...props, from: { bias: 0 }, to: { bias: bad } }],
        })).toThrow(/bias/);
      }
      for (const bad of [4, -1, 0.5, 'full']) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...props, from: { visualCamAlign: 0 }, to: { visualCamAlign: bad } }],
        })).toThrow(/visualCamAlign/);
      }
      expect(() => assertApplyOpsRequest({
        ops: [{ ...props, from: { presetName: 1 }, to: { presetName: 'X' } }],
      })).toThrow(/presetName/);
    });

    it('takes dynamicShadows on the same two bits', () => {
      expect(() => assertApplyOpsRequest({
        ops: [{ ...props, from: { dynamicShadows: 0 }, to: { dynamicShadows: 1 } }],
      })).not.toThrow();
      for (const bad of [4, -1, 0.5, '1', null]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...props, from: { dynamicShadows: 0 }, to: { dynamicShadows: bad } }],
        })).toThrow(/dynamicShadows/);
      }
    });

    it('takes the seven decal fields, bounded by what the archive holds', () => {
      // Whether the VOB *has* a decal is not knowable here — the main process
      // holds no world of its own — so this layer checks the shape and the
      // binding makes the per-VOB refusal. The op builder refuses it earlier
      // still, on a `getVobProps` read that answered `decal: null`.
      expect(() => assertApplyOpsRequest({
        ops: [{
          ...props,
          from: {
            decalDimension: [40, 40], decalOffset: [0, 0], decalTwoSided: true,
            decalAlphaFunc: 2, decalTextureAnimFps: 0, decalAlphaWeight: 200,
            decalIgnoreDaylight: false,
          },
          to: {
            decalDimension: [55, 65], decalOffset: [-3, 7], decalTwoSided: false,
            decalAlphaFunc: 6, decalTextureAnimFps: 9.5, decalAlphaWeight: 128,
            decalIgnoreDaylight: true,
          },
        }],
      })).not.toThrow();

      const bad: Record<string, unknown[]> = {
        decalDimension: [[1], [1, 2, 3], 'x', [1, NaN], null, [-1, 0]],
        decalOffset: [[], [0, 0, 0], 5, [Infinity, 0]],
        decalAlphaFunc: [7, -1, 1.5, '2'],
        decalAlphaWeight: [256, -1, 0.5, '80'],
        decalTextureAnimFps: [-1, Infinity, '9'],
        decalTwoSided: [1, 'true', null],
        decalIgnoreDaylight: [0, 'false'],
      };
      for (const [key, values] of Object.entries(bad)) {
        for (const value of values) {
          expect(() => assertApplyOpsRequest({
            ops: [{ ...props, from: { [key]: value }, to: { [key]: value } }],
          })).toThrow(new RegExp(key));
        }
      }
    });

    it('holds a mob\'s item and a lock\'s key to the Daedalus symbol shape', () => {
      // The third and fourth fields whose value names a script symbol
      // (level-editor.md §16.3). Same split as `instance` and `contents`: the
      // shape here, the project's item index in the renderer — and `to` only,
      // so a world that already holds something odd can still be repaired.
      const mob = (className: string, to: Record<string, unknown>) => ({
        op: 'SetVobClassProp',
        vob: 16,
        path: '0/17',
        className,
        from: Object.fromEntries(Object.keys(to).map((key) => [key, ''])),
        to,
      });

      expect(() => assertApplyOpsRequest({ ops: [mob('oCMobInter', { item: 'ItKe_Lockpick' })] }))
        .not.toThrow();
      expect(() => assertApplyOpsRequest({
        ops: [mob('oCMobDoor', { item: 'ItKe_Lockpick', key: 'ItKe_DoorKey' })],
      })).not.toThrow();

      // Empty is legal on both, unlike on `instance`: a mob usable bare-handed
      // needs no item and an unlocked door no key.
      expect(() => assertApplyOpsRequest({ ops: [mob('oCMobContainer', { item: '', key: '' })] }))
        .not.toThrow();

      for (const bad of ['It Ke_Lockpick', '1ItKe', 'ItKe-Lockpick', 'ItKe;Lockpick']) {
        expect(() => assertApplyOpsRequest({ ops: [mob('oCMobInter', { item: bad })] }))
          .toThrow(/item/);
        expect(() => assertApplyOpsRequest({ ops: [mob('oCMobDoor', { key: bad })] }))
          .toThrow(/key/);
      }

      // A mover controller's `key` is a keyframe number and is not touched by
      // any of this — the shape check is per class, like the catalogue.
      expect(() => assertApplyOpsRequest({
        ops: [{
          op: 'SetVobClassProp',
          vob: 17,
          path: '0/18',
          className: 'zCMoverController',
          from: { key: 0 },
          to: { key: 3 },
        }],
      })).not.toThrow();
    });

    it('rejects sides that do not carry the same properties', () => {
      // The inverse is `from` and `to` swapped. Sides that disagree give an
      // undo that restores a different set of fields than the op wrote, and
      // nothing shows it until somebody presses Ctrl+Z.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...props, from: { name: 'A' }, to: { name: 'B', showVisual: true } }],
      })).toThrow(/same properties/);
    });

    it('rejects an op that sets nothing', () => {
      expect(() => assertApplyOpsRequest({
        ops: [{ ...props, from: {}, to: {} }],
      })).toThrow(/sets no properties/);
    });

    it('takes a box only for a change of visual', () => {
      const box = [-1, -1, -1, 1, 1, 1];
      expect(() => assertApplyOpsRequest({
        ops: [{
          ...props,
          from: { visual: 'A.3DS' }, to: { visual: 'B.3DS' },
          fromBbox: box, toBbox: box,
        }],
      })).not.toThrow();
      // Nothing but a visual swap can move the box, and the binding refuses one
      // that no swap justifies — so a batch carrying it never starts.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...props, toBbox: box }],
      })).toThrow(/visual/);
    });

    it('rejects a box that is not six finite numbers', () => {
      const visual = { ...props, from: { visual: 'A.3DS' }, to: { visual: 'B.3DS' } };
      for (const bad of [[1, 2, 3], new Array(7).fill(0), [1, 2, 3, 4, 5, NaN], '0']) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...visual, toBbox: bad }] })).toThrow(/Bbox/);
      }
    });

    it('rejects sides that are not objects at all', () => {
      for (const bad of [null, 'name', 42, ['name']]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...props, from: bad, to: bad }],
        })).toThrow(/from|to/);
      }
    });

    it('still takes all eight base keys at once', () => {
      // The regression the class-property branch next door could break: the two
      // ops share `from`/`to` names and differ only by `op`, so a branch that
      // caught the wrong one would refuse every base edit in the app.
      const all = {
        name: 'BARREL', visual: 'BARREL.3DS', showVisual: true, vobStatic: true,
        ambient: false, cdStatic: true, cdDynamic: false, physicsEnabled: true,
      };
      expect(() => assertApplyOpsRequest({ ops: [{ ...props, from: all, to: all }] }))
        .not.toThrow();
    });
  });

  describe('a class property change', () => {
    // The first op whose legal key set depends on *which VOB it addresses*. The
    // validator has no world and no index, so `className` is the only thing that
    // makes a key legal here — a declaration of intent the binding re-checks
    // against the VOB's real type.
    const instance = {
      op: 'SetVobClassProp',
      vob: 3,
      path: '0/4',
      className: 'oCItem',
      from: { instance: 'ITMW_1H_SWORD_01' },
      to: { instance: 'ITMW_2H_AXE_01' },
    };
    const light = {
      op: 'SetVobClassProp',
      vob: 7,
      path: '0/9',
      className: 'zCVobLight',
      from: { range: 1500, color: [255, 240, 200, 255] },
      to: { range: 2000, color: [200, 200, 255, 255] },
    };

    // Increment 2's classes: the sound family and the zones. Each is one
    // catalogue entry away from the two above, and this validator reads the
    // catalogue — so what these cases actually pin is that the entry is *there*,
    // which is the half of the change that `assertApplyOpsRequest` is famous for
    // being shipped without (`ReparentVob`).
    const sound = {
      op: 'SetVobClassProp',
      vob: 11,
      path: '0/12',
      className: 'zCVobSound',
      from: { soundName: 'OW_CRICKET', volume: 50, radius: 1500, coneAngle: 0 },
      to: { soundName: 'OW_OWL', volume: 80, radius: 2500, coneAngle: 90 },
    };
    const daytime = {
      ...sound,
      className: 'zCVobSoundDaytime',
      from: { ...sound.from, startTime: 6, endTime: 20, soundName2: 'OW_OWL_NIGHT' },
      to: { ...sound.to, startTime: 8, endTime: 18, soundName2: 'OW_WOLF_NIGHT' },
    };
    const fog = {
      op: 'SetVobClassProp',
      vob: 12,
      path: '0/13',
      className: 'zCZoneZFog',
      from: { rangeCenter: 12000, innerRangePercentage: 0.5, color: [120, 130, 140, 255] },
      to: { rangeCenter: 9000, innerRangePercentage: 0.25, color: [10, 20, 30, 255] },
    };
    const farPlane = {
      op: 'SetVobClassProp',
      vob: 13,
      path: '0/14',
      className: 'zCZoneVobFarPlane',
      from: { vobFarPlaneZ: 8000, innerRangePercentage: 0.75 },
      to: { vobFarPlaneZ: 12000, innerRangePercentage: 0.5 },
    };
    const music = {
      op: 'SetVobClassProp',
      vob: 14,
      path: '0/15',
      className: 'oCZoneMusic',
      from: { reverb: -30, volume: 0.5 },
      to: { reverb: -10, volume: 0.9 },
    };

    // The third array kind (level-editor.md §16.3, decided 2026-09-12). An
    // earthquake's amplitude is a float triple where the two array kinds before
    // it were four whole channels and two floats, so what this pins is the
    // arity: the binding reads the three positionally into a `Vec3`, and a
    // two-element or four-element array would leave a component to whatever the
    // struct held.
    const earthquake = {
      op: 'SetVobClassProp',
      vob: 15,
      path: '0/16',
      className: 'zCEarthquake',
      from: { radius: 2000, duration: 5, amplitude: [10, 4, 10] },
      to: { radius: 3500, duration: 2.5, amplitude: [-20, 40, 0] },
    };

    it('accepts an item instance and a light', () => {
      expect(() => assertApplyOpsRequest({ ops: [instance] })).not.toThrow();
      expect(() => assertApplyOpsRequest({ ops: [light] })).not.toThrow();
    });

    it('takes an earthquake, and holds its amplitude to three finite numbers', () => {
      expect(() => assertApplyOpsRequest({ ops: [earthquake] })).not.toThrow();

      const bad: Record<string, unknown[]> = {
        // Arity first, in both directions, because that is the whole reason a
        // third kind exists rather than a reused `vec2`.
        amplitude: [[1, 2], [1, 2, 3, 4], [1, 2, NaN], [1, 2, Infinity], 'x', 5, null, []],
        radius: [-1, Infinity, '2000'],
        duration: [-0.5, NaN, '5'],
      };
      for (const [key, values] of Object.entries(bad)) {
        for (const value of values) {
          expect(() => assertApplyOpsRequest({
            ops: [{ ...earthquake, from: { [key]: value }, to: { [key]: value } }],
          })).toThrow(new RegExp(key));
        }
      }

      // A negative component is legal and a negative radius is not: the
      // amplitude is a displacement per axis, the radius a distance.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...earthquake, from: { amplitude: [0, 0, 0] }, to: { amplitude: [-30, -1, -0.5] } }],
      })).not.toThrow();
    });

    it('holds a chest’s contents to the archive grammar, on `to` only (§16.26 row 2)', () => {
      // The second field whose value names script symbols: the grammar here,
      // the item index in the renderer, and `from` left alone so a chest a
      // hand-edited world holds oddly can still be repaired and undone.
      const chest = (from: unknown, to: unknown) => ({
        op: 'SetVobClassProp', vob: 16, path: '0/17', className: 'oCMobContainer',
        from: { contents: from }, to: { contents: to },
      });
      expect(() => assertApplyOpsRequest({ ops: [chest('', 'ItMi_Gold:26,ItFo_Fish')] })).not.toThrow();
      expect(() => assertApplyOpsRequest({ ops: [chest('ItMi_Gold:26', '')] })).not.toThrow();
      expect(() => assertApplyOpsRequest({ ops: [chest('ItMi_Gold:32;ItPo_Health_02:3', 'ItMi_Gold:32')] })).not.toThrow();
      for (const bad of ['ItMi_Gold:0', 'ItMi Gold', '1Gold:2', 'ItMi_Gold:2.5', 'ItMi_Gold,,ItFo_Fish', `ItMi_Gold:${'9'.repeat(5000)}`]) {
        expect(() => assertApplyOpsRequest({ ops: [chest('', bad)] })).toThrow(/to\.contents must be a list of item instances/);
      }
      expect(() => assertApplyOpsRequest({ ops: [chest(42, '')] })).toThrow(/from\.contents/);
    });

    it('accepts the sound family and the three zones', () => {
      for (const op of [sound, daytime, fog, farPlane, music]) {
        expect(() => assertApplyOpsRequest({ ops: [op] })).not.toThrow();
      }
    });

    it('accepts an enum, in the set and out of it, and refuses a fraction', () => {
      // §16.21: the validator holds no set, deliberately. `soundMaterial` 97 is
      // a value no `SoundMaterialType` names, and a world that holds one must
      // survive being edited beside it — an undo writes the `from` side back, so
      // a validator that refused out-of-set values would refuse the restore. A
      // fraction is still refused: the archive member is a `uint32_t`, so 2.5
      // truncates on the cast in C++ and reports success.
      const material = (from: unknown, to: unknown) => ({
        op: 'SetVobClassProp',
        vob: 15,
        path: '0/16',
        className: 'oCMobDoor',
        from: { soundMaterial: from },
        to: { soundMaterial: to },
      });
      expect(() => assertApplyOpsRequest({ ops: [material(0, 2)] })).not.toThrow();
      expect(() => assertApplyOpsRequest({ ops: [material(97, 2)] })).not.toThrow();
      expect(() => assertApplyOpsRequest({ ops: [material(0, 2.5)] }))
        .toThrow(/to\.soundMaterial must be a whole number/);
      expect(() => assertApplyOpsRequest({ ops: [material(0, -1)] }))
        .toThrow(/to\.soundMaterial must be 0 or greater/);
      expect(() => assertApplyOpsRequest({ ops: [material(0, 'WOOD')] }))
        .toThrow(/to\.soundMaterial must be a whole number/);
    });

    it('accepts the light, sound and mover enums the catalogue now carries', () => {
      // The half of the change `ReparentVob` shipped without: a key with no
      // branch here is refused at the one layer every other test mocks past.
      const enums: Array<[string, string, number]> = [
        ['zCVobLight', 'lightType', 1],
        ['zCVobLight', 'quality', 2],
        ['zCVobSound', 'mode', 2],
        ['zCVobSound', 'volumeType', 1],
        ['zCVobSoundDaytime', 'mode', 1],
        ['zCMover', 'behavior', 3],
        ['oCMobContainer', 'soundMaterial', 4],
      ];
      for (const [className, key, value] of enums) {
        expect(() => assertApplyOpsRequest({
          ops: [{
            op: 'SetVobClassProp', vob: 3, path: '0/4', className,
            from: { [key]: 0 }, to: { [key]: value },
          }],
        })).not.toThrow();
      }
    });

    it('accepts what a VOB is wired to, on a trigger and on a mob alike', () => {
      // The layer every other suite mocks past, on the two key sets that
      // arrived 2026-09-12: the `VTrigger` base `oCTriggerScript` never got,
      // and `VInteractiveObject.target`. There is no branch here for either —
      // a `vobName` has no grammar, so the catalogue's `string` kind is the
      // whole shape check — which is exactly why the catalogue entry has to be
      // pinned from this side too.
      const wired: Array<[string, string, unknown, unknown]> = [
        ['oCTriggerScript', 'target', 'OLD_GATE', 'GATE_MOVER'],
        ['oCTriggerScript', 'fireDelaySec', 0, 1.5],
        ['oCTriggerScript', 'respondToNpc', false, true],
        ['oCTriggerScript', 'maxActivationCount', -1, 3],
        ['oCMobInter', 'target', '', 'GATE MOVER'],
        ['oCMobBed', 'target', '', 'SLEEPER'],
        ['oCMobDoor', 'target', '', 'DOOR_TRIGGER_ÄÖÜ'],
        ['oCMobContainer', 'target', '', 'CHEST_TRIGGER'],
        ['oCMobFire', 'target', '', 'FIRE_TRIGGER'],
      ];
      for (const [className, key, from, to] of wired) {
        expect(() => assertApplyOpsRequest({
          ops: [{
            op: 'SetVobClassProp', vob: 3, path: '0/4', className, from: { [key]: from }, to: { [key]: to },
          }],
        })).not.toThrow();
      }
      // The family's two item-instance strings are no longer the pointed
      // absence here — they are catalogued (2026-09-12) and are checked by the
      // Daedalus-symbol shape below, not by this `vobName` rule. A class that
      // does not declare one is still refused, which is what keeps this a
      // statement about the catalogue rather than about strings in general.
      expect(() => assertApplyOpsRequest({
        ops: [{
          op: 'SetVobClassProp', vob: 3, path: '0/4', className: 'oCMOB',
          from: { item: '' }, to: { item: 'ITKE_X' },
        }],
      })).toThrow(/has no class property item/);
      expect(() => assertApplyOpsRequest({
        ops: [{
          op: 'SetVobClassProp', vob: 3, path: '0/4', className: 'oCMobInter',
          from: { key: '' }, to: { key: 'ITKE_X' },
        }],
      })).toThrow(/has no class property key/);
    });

    it('accepts a mover controller and a lens flare, the two classes #260 catalogued', () => {
      // Both were readable and uncatalogued, so a selected one drew an empty
      // property section — and this validator is the layer that would have
      // refused the first op either of them sent, whatever the grid offered.
      expect(() => assertApplyOpsRequest({
        ops: [{
          op: 'SetVobClassProp', vob: 3, path: '0/4', className: 'zCMoverController',
          from: { target: 'OLD_GATE', message: 0, key: 0 },
          to: { target: 'GATE_MOVER', message: 3, key: 7 },
        }],
      })).not.toThrow();
      expect(() => assertApplyOpsRequest({
        ops: [{
          op: 'SetVobClassProp', vob: 3, path: '0/4', className: 'zCVobLensFlare',
          from: { fx: '' }, to: { fx: 'SUN_FLARE' },
        }],
      })).not.toThrow();

      // `message` is an enum, so it is bounded by nothing — a world may hold a
      // value the set does not name and an undo has to write it back — but a
      // fraction still truncates on the cast in C++ and is refused here.
      expect(() => assertApplyOpsRequest({
        ops: [{
          op: 'SetVobClassProp', vob: 3, path: '0/4', className: 'zCMoverController',
          from: { message: 0 }, to: { message: 97 },
        }],
      })).not.toThrow();
      expect(() => assertApplyOpsRequest({
        ops: [{
          op: 'SetVobClassProp', vob: 3, path: '0/4', className: 'zCMoverController',
          from: { message: 0 }, to: { message: 1.5 },
        }],
      })).toThrow(/to\.message must be a whole number/);

      // And the class name is what makes a key legal: a lens flare has no
      // target, a controller has no `fx`.
      expect(() => assertApplyOpsRequest({
        ops: [{
          op: 'SetVobClassProp', vob: 3, path: '0/4', className: 'zCVobLensFlare',
          from: { target: '' }, to: { target: 'X' },
        }],
      })).toThrow(/has no class property target/);
      expect(() => assertApplyOpsRequest({
        ops: [{
          op: 'SetVobClassProp', vob: 3, path: '0/4', className: 'zCMoverController',
          from: { fx: '' }, to: { fx: 'X' },
        }],
      })).toThrow(/has no class property fx/);
    });

    it('refuses an item instance that is not the shape of a Daedalus symbol', () => {
      // `oCItem.instance` is the one class field whose value is a *name in
      // another file*, and ZenGin crashes on one no script declares
      // (level-editor.md §14.1). *Which* names exist is not a question this
      // process can answer — it holds no item index — so what it refuses is the
      // shape: anything that could not be a Daedalus symbol could not be an
      // instance either, whatever scripts are loaded.
      for (const bad of ['ITMW 1H SWORD', '', '1SWORD', 'ITMW-1H', 'ITMW_1H_SWORD_01\n', '"X"']) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...instance, from: { instance: 'ITMW_1H_SWORD_01' }, to: { instance: bad } }],
        })).toThrow(/to\.instance must be a Daedalus instance name/);
      }
      // A leading underscore is legal Daedalus, and so is a name with no digits.
      for (const good of ['_HIDDEN_ITEM', 'ItMw_1h_Sword_01', 'X']) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...instance, from: { instance: 'ITMW_1H_SWORD_01' }, to: { instance: good } }],
        })).not.toThrow();
      }
    });

    it('refuses a script function name that is not the shape of a Daedalus symbol', () => {
      // The three fields whose value is a *function* in another file (#269):
      // `oCTriggerScript.function` is what the trigger calls, and a
      // `VInteractiveObject`'s two are what gates its use and what runs when it
      // changes state. Which functions exist is the renderer's question — this
      // process holds the function index no more than it holds the item one —
      // so what it refuses here is the shape.
      const trigger = {
        op: 'SetVobClassProp', vob: 3, path: '0/4', className: 'oCTriggerScript',
        from: { function: 'TriggerFunc_Door' }, to: { function: 'TriggerFunc_Gate' },
      };
      for (const bad of ['Trigger Func', '1Func', 'Func-Door', 'Func\n', '"F"']) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...trigger, to: { function: bad } }],
        })).toThrow(/to\.function must be a Daedalus function name/);
      }
      for (const good of ['_HiddenFunc', 'TriggerFunc_Door', 'F']) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...trigger, to: { function: good } }],
        })).not.toThrow();
      }
      // Empty passes, as it does for `item` and `key` and unlike `instance`: a
      // trigger with no script function, and a mob with no condition, are the
      // ordinary state of both — and clearing the field has to stay possible.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...trigger, to: { function: '' } }],
      })).not.toThrow();

      const mob = {
        op: 'SetVobClassProp', vob: 3, path: '0/4', className: 'oCMobDoor',
        from: { conditionFunction: '' }, to: { conditionFunction: 'Cond Door' },
      };
      expect(() => assertApplyOpsRequest({ ops: [mob] }))
        .toThrow(/to\.conditionFunction must be a Daedalus function name/);
      expect(() => assertApplyOpsRequest({
        ops: [{ ...mob, from: { onStateChangeFunction: '' }, to: { onStateChangeFunction: 'On Change' } }],
      })).toThrow(/to\.onStateChangeFunction must be a Daedalus function name/);
      // And `from` is not checked, for the reason `instance`'s is not: it is
      // what the world already holds.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...trigger, from: { function: 'has a space' }, to: { function: 'Fixed' } }],
      })).not.toThrow();
    });

    it('takes an op that repairs an instance the world already holds', () => {
      // `to` is checked and `from` deliberately is not. `from` is the value the
      // world *has*, and a third-party or hand-edited world is free to hold
      // something the shape check refuses — refusing it here would block the one
      // edit that repairs it, and would block the undo of an edit that has
      // already applied.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...instance, from: { instance: '' }, to: { instance: 'ITMW_2H_AXE_01' } }],
      })).not.toThrow();
    });

    it('leaves every other class string alone', () => {
      // The shape check is `oCItem.instance` and nothing else. A sound name is a
      // file name in the VFS, not a symbol, and refusing a dot or a space in one
      // would refuse retail data.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...sound, from: { soundName: 'OW_CRICKET' }, to: { soundName: 'OW CRICKET.WAV' } }],
      })).not.toThrow();
    });

    it('accepts a base sound field on a daytime sound, and refuses it the other way', () => {
      // The inheritance, at the layer that decides legality. `zCVobSoundDaytime`
      // derives from `zCVobSound`, so `radius` is legal on both — while
      // `startTime` is legal only on the derived one, and a catalogue that
      // flattened the two would let it through on a plain sound the binding
      // would then refuse mid-batch.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...daytime, from: { radius: 1500 }, to: { radius: 2500 } }],
      })).not.toThrow();
      expect(() => assertApplyOpsRequest({
        ops: [{ ...sound, from: { startTime: 6 }, to: { startTime: 8 } }],
      })).toThrow(/zCVobSound has no class property startTime/);
    });

    it('refuses a zone field on the wrong zone', () => {
      // The three zones are three unrelated classes that read like one family,
      // which is exactly the mistake this op carries a `className` to catch.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...farPlane, from: { rangeCenter: 1 }, to: { rangeCenter: 2 } }],
      })).toThrow(/zCZoneVobFarPlane has no class property rangeCenter/);
      expect(() => assertApplyOpsRequest({
        ops: [{ ...fog, from: { vobFarPlaneZ: 1 }, to: { vobFarPlaneZ: 2 } }],
      })).toThrow(/zCZoneZFog has no class property vobFarPlaneZ/);
      expect(() => assertApplyOpsRequest({
        ops: [{ ...music, from: { color: [0, 0, 0, 255] }, to: { color: [1, 1, 1, 255] } }],
      })).toThrow(/oCZoneMusic has no class property color/);
    });

    it('refuses a negative sound volume, a daytime hour outside 0-24, and an inner range above 1', () => {
      // All bounds are the catalogue's. `startTime`/`endTime` are hours of the
      // day — 24 is a bound and not a modulus, so a caller meaning midnight
      // means 0.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...sound, from: { volume: 50 }, to: { volume: -1 } }],
      })).toThrow(/to\.volume must be 0 or greater/);
      // No maximum on the volume: retail NewWorld holds 130 and 150 (measured
      // 2026-08-27), so ZenKit's "percent (0-100)" doc is wrong against the
      // game's own data and a max of 100 would refuse it.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...sound, from: { volume: 50 }, to: { volume: 150 } }],
      })).not.toThrow();
      expect(() => assertApplyOpsRequest({
        ops: [{ ...daytime, from: { endTime: 20 }, to: { endTime: 24.5 } }],
      })).toThrow(/to\.endTime must be 24 or less/);
      expect(() => assertApplyOpsRequest({
        ops: [{ ...sound, from: { coneAngle: 0 }, to: { coneAngle: 361 } }],
      })).toThrow(/to\.coneAngle must be 360 or less/);
      // `innerRangePercentage` is stored 0..1, not 0..100 — measured over the
      // three retail worlds (every value in [0.1, 1.0], the `…Default` zones
      // exactly 1.0), where ZenKit's docs say "Unknown".
      expect(() => assertApplyOpsRequest({
        ops: [{ ...fog, from: { innerRangePercentage: 0.5 }, to: { innerRangePercentage: 1.5 } }],
      })).toThrow(/to\.innerRangePercentage must be 1 or less/);
      expect(() => assertApplyOpsRequest({
        ops: [{ ...farPlane, from: { innerRangePercentage: 0.5 }, to: { innerRangePercentage: 1.5 } }],
      })).toThrow(/to\.innerRangePercentage must be 1 or less/);
    });

    it('accepts the booleans and the one integer, and refuses each as the other kind', () => {
      // The two kinds increment 3 exists for, at the layer every other test
      // mocks past. A `bool` that arrives as `0` and an `int` that arrives as
      // `1.5` are the exact mistakes they are here to stop: a truthy number
      // coerced into a byte nobody chose, and a fraction truncated on the cast
      // to `int32_t` at the bottom of a batch that has already applied.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...sound, from: { obstruction: true }, to: { obstruction: false } }],
      })).not.toThrow();
      expect(() => assertApplyOpsRequest({
        ops: [{ ...fog, from: { overrideColor: false }, to: { overrideColor: true } }],
      })).not.toThrow();
      expect(() => assertApplyOpsRequest({
        ops: [{ ...music, from: { priority: 2 }, to: { priority: 7 } }],
      })).not.toThrow();
      // Zero is a priority and `false` is a value, so neither may be refused for
      // being falsy — the mistake a `!value` check makes.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...music, from: { enabled: true, priority: 3 }, to: { enabled: false, priority: 0 } }],
      })).not.toThrow();

      for (const bad of [0, 1, 'true', null, [], 1.5]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...sound, from: { ambient3d: false }, to: { ambient3d: bad } }],
        })).toThrow(/to\.ambient3d must be true or false/);
      }
      for (const bad of [1.5, -0.5, true, '3', NaN, Infinity]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...music, from: { priority: 1 }, to: { priority: bad } }],
        })).toThrow(/to\.priority must be a whole number/);
      }
      // The bound is the catalogue's, and it is separate from the whole-number
      // check: -1 is an integer and still refused.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...music, from: { priority: 1 }, to: { priority: -1 } }],
      })).toThrow(/to\.priority must be 0 or greater/);
      // Both sides are walked, so an inverse an undo would write is refused too.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...music, from: { priority: 1.5 }, to: { priority: 2 } }],
      })).toThrow(/from\.priority must be a whole number/);
    });

    it('accepts a negative music reverb, which is the whole reason it has no bound', () => {
      // ZenGin's reverb level is negative decibels. A `min: 0` copied from the
      // light's range would refuse every music zone in a retail world.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...music, from: { reverb: -100 }, to: { reverb: -0.5 } }],
      })).not.toThrow();
      // …and it is still a number.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...music, from: { reverb: -100 }, to: { reverb: '-1' } }],
      })).toThrow(/to\.reverb must be a finite number/);
    });

    it('refuses a sound name that is not a string, and a fog colour that is not four channels', () => {
      for (const bad of [42, null, ['OW'], true]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...sound, from: { soundName: 'OW_CRICKET' }, to: { soundName: bad } }],
        })).toThrow(/to\.soundName must be a string/);
      }
      for (const bad of [[120, 130, 140], [120, 130, 140, 256], [120, 130, 140.5, 255], 'grey']) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...fog, from: { color: [0, 0, 0, 255] }, to: { color: bad } }],
        })).toThrow(/to\.color must be four whole channels/);
      }
    });

    it('accepts one key of a class that has two', () => {
      expect(() => assertApplyOpsRequest({
        ops: [{ ...light, from: { range: 1500 }, to: { range: 2000 } }],
      })).not.toThrow();
    });

    it('mixes with a move and an old-style property change in one batch', () => {
      // Neither structural nor renumbering, so a class edit batches with the
      // base edit the same grid emits — and the validator must not be the layer
      // that decides otherwise.
      const base = {
        op: 'SetVobProp', vob: 7, path: '0/9',
        from: { showVisual: true }, to: { showVisual: false },
        fromBbox: null, toBbox: null,
      };
      expect(() => assertApplyOpsRequest({ ops: [move, base, light] })).not.toThrow();
    });

    it('rejects a key that belongs to another class', () => {
      // The whole reason the op carries a class: without it `{ range: 500 }` on
      // an item would be discovered in C++ at the bottom of a batch that has
      // already applied half of itself.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...instance, from: { range: 500 }, to: { range: 900 } }],
      })).toThrow(/oCItem has no class property range/);
      expect(() => assertApplyOpsRequest({
        ops: [{ ...light, from: { instance: 'A' }, to: { instance: 'B' } }],
      })).toThrow(/zCVobLight has no class property instance/);
    });

    it('rejects a class the catalogue does not know', () => {
      // A world has 37 classes and the catalogue has fewer. With no entry there is
      // no key the op could legally carry, so the refusal is the class itself
      // rather than every key of it in turn.
      for (const bad of ['oCNpc', 'zCVob', '', 'toString', 42, null, undefined]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...instance, className: bad }] }))
          .toThrow(/no class properties are known/);
      }
    });

    it('rejects className smuggled in as a property key', () => {
      // It is a top-level field of the op, and a key of that name in `from`/`to`
      // would be a props object shaped to look like one the binding writes.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...instance, from: { className: 'oCItem' }, to: { className: 'zCVobLight' } }],
      })).toThrow(/no class property className/);
    });

    it('rejects an instance that is not a string', () => {
      for (const bad of [42, null, ['A'], { name: 'A' }, true]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...instance, from: { instance: 'A' }, to: { instance: bad } }],
        })).toThrow(/to\.instance must be a string/);
      }
    });

    it('rejects a range that is not a finite number', () => {
      for (const bad of [NaN, Infinity, '1500', null, [1500]]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...light, from: { range: 1 }, to: { range: bad } }],
        })).toThrow(/to\.range must be a finite number/);
      }
    });

    it('rejects a negative range', () => {
      // The bound is the catalogue's, not this file's: a light with a negative
      // range is a light ZenGin renders as nothing at all.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...light, from: { range: 1 }, to: { range: -1 } }],
      })).toThrow(/to\.range must be 0 or greater/);
    });

    it('rejects a colour that is not four whole channels in range', () => {
      // Fixed arity, because the binding reads it positionally as r, g, b and
      // the alpha ZenGin keeps — a three-element colour would leave one channel
      // to whatever the struct happened to hold.
      for (const bad of [[255, 240, 200], [255, 240, 200, 255, 0], [255, 240, 200, 256],
        [-1, 0, 0, 255], [255, 240, 200.5, 255], [255, 240, '200', 255], null, 255]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...light, from: { color: [0, 0, 0, 255] }, to: { color: bad } }],
        })).toThrow(/to\.color must be four whole channels/);
      }
    });

    it('rejects sides that do not carry the same class properties', () => {
      // The inverse is `from` and `to` swapped, so sides that disagree give an
      // undo that restores a different set of fields than the op wrote.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...light, from: { range: 1500 }, to: { range: 2000, color: [0, 0, 0, 255] } }],
      })).toThrow(/same class properties/);
      expect(() => assertApplyOpsRequest({
        ops: [{ ...light, from: { color: [0, 0, 0, 255] }, to: { range: 2000 } }],
      })).toThrow(/same class properties/);
    });

    it('rejects an op that sets nothing', () => {
      expect(() => assertApplyOpsRequest({ ops: [{ ...instance, from: {}, to: {} }] }))
        .toThrow(/sets no class properties/);
    });

    it('rejects sides that are not objects at all', () => {
      for (const bad of [null, 'instance', 42, ['instance']]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...instance, from: bad, to: bad }] }))
          .toThrow(/from|to/);
      }
    });

    it('rejects a vob or a path that is not an address', () => {
      for (const bad of [-1, 1.5, '3', NaN]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...instance, vob: bad }] })).toThrow(/vob/);
      }
      for (const bad of ['', '/', '0//2', 'a/b', '0/4/', 3, null]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...instance, path: bad }] })).toThrow(/path/);
      }
    });

    it('rejects anything beyond the six fields it carries', () => {
      // No field in this slice can move the culling box, so a `fromBbox` on one
      // is either a `SetVobProp` mislabelled or a caller assuming a box gets
      // refitted — and both are quieter as a refusal than as a field the writer
      // drops on the floor.
      for (const extra of ['fromBbox', 'toBbox', 'parentPath', 'name']) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...instance, [extra]: null }] }))
          .toThrow(new RegExp(extra));
      }
    });
  });

  describe('an add', () => {
    const add = {
      op: 'AddVob',
      vob: 12,
      path: '3',
      parentPath: null,
      from: null,
      to: { name: 'PLACED', visual: 'CRATE.3DS', position: [1, 2, 3] },
    };

    it('is accepted under a parent as well as at the roots', () => {
      // `parentPath` reaches C++ and walks the VOB tree, exactly as an op's
      // `path` does — so it is checked in the same shape and not merely for
      // being a string.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...add, path: '2/1', parentPath: '2' }],
      })).not.toThrow();
      for (const bad of ['', '/', '0//2', 'a/b', '0/2/', 3, undefined]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...add, parentPath: bad }],
        })).toThrow(/parentPath/);
      }
    });

    it('crosses this boundary only as an add', () => {
      expect(() => assertApplyOpsRequest({ ops: [add] })).not.toThrow();
      // Its inverse — the sides swapped, which is a delete — is built by
      // `invertOp` in the main process off the undo stack and never sent. As a
      // request it is a subtree delete wearing an add's name: it skips every
      // `DeleteVob` guard, and undoing it inserts a bare `zCVob` where a retail
      // `oCMobContainer` and its children stood — which is exactly the false
      // restore §7's retained subtree exists to avoid.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...add, from: add.to, to: null }],
      })).toThrow(/DeleteVob/);
    });

    it('rejects an op that is neither an add nor a delete', () => {
      // Both null does nothing; neither null is an add and a delete at once,
      // and `writeOp` would then read it as an insert in *both* directions — so
      // the VOB would never come back off an undo.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...add, from: null, to: null }],
      })).toThrow(/DeleteVob/);
      expect(() => assertApplyOpsRequest({
        ops: [{ ...add, from: add.to, to: add.to }],
      })).toThrow(/from must be null/);
    });

    it('requires a position, in three finite numbers', () => {
      expect(() => assertApplyOpsRequest({
        ops: [{ ...add, to: { name: 'NO_WHERE' } }],
      })).toThrow(/position/);
      for (const bad of [[1, 2], [1, 2, NaN], '1,2,3', null]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...add, to: { position: bad } }],
        })).toThrow(/position/);
      }
    });

    it('rejects a property the binding cannot author', () => {
      // `physicsEnabled` is in the flag word the property op writes, and
      // `insertVob` does not take it — ZenGin writes that field only for some
      // world formats and cannot set it in the Spacer at all. Sharing one list
      // between the two would wave through exactly what the binding refuses.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...add, to: { position: [0, 0, 0], physicsEnabled: true } }],
      })).toThrow(/physicsEnabled/);
      expect(() => assertApplyOpsRequest({
        ops: [{ ...add, to: { position: [0, 0, 0], scale: 2 } }],
      })).toThrow(/scale/);
    });

    it('takes a class the binding can author, and refuses one it cannot', () => {
      // The class is the object's C++ type and the binding's set of
      // constructions is closed (level-editor.md §16.15, I1), so a class it has
      // no construction for cannot be authored as a `zCVob` wearing the name —
      // `setVobClassProp` would then refuse every property of it.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...add, to: { position: [0, 0, 0], class: 'zCVob' } }],
      })).not.toThrow();
      expect(() => assertApplyOpsRequest({
        ops: [{ ...add, to: { position: [0, 0, 0], class: 'oCItem', instance: 'ITFO_APPLE' } }],
      })).not.toThrow();
      // The lights and the sounds (I2) and the trigger family (I3), none of
      // which takes an instance or needs one.
      for (const className of [
        'zCVobLight', 'zCVobSound', 'zCVobSoundDaytime',
        'zCTrigger', 'zCTriggerList', 'oCTriggerScript', 'oCTriggerChangeLevel',
        'zCMover', 'zCCodeMaster', 'zCMessageFilter',
        // The movable-object family and the damage volume (I4).
        'oCMobInter', 'oCMobBed', 'oCMobLadder', 'oCMobSwitch', 'oCMobWheel',
        'oCMobDoor', 'oCMobContainer', 'oCTouchDamage',
      ]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...add, to: { position: [0, 0, 0], class: className } }],
        })).not.toThrow();
        expect(() => assertApplyOpsRequest({
          ops: [{ ...add, to: { position: [0, 0, 0], class: className, instance: 'ITFO_APPLE' } }],
        })).toThrow(/instance/);
      }
      // `zCTriggerScript` is the pointed one since I3 and `zCTouchDamage` since
      // I4: both classes *are* authorable and a world spells both with the `oC`
      // prefix, so the spoken name is still one the binding refuses.
      // `oCMobDoor` was in this list until I4 made it authorable; `oCMobFire`
      // is the catalogued class of that family which I4 deliberately left out.
      for (const bad of ['oCMobFire', 'zCTouchDamage', 'zCTriggerScript', 'ocitem', '', 7, null]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...add, to: { position: [0, 0, 0], class: bad } }],
        })).toThrow(/class/);
      }
    });

    it('pairs the instance with the one class that has one', () => {
      // An `instance` on any other class is a mistake about the class, and an
      // `oCItem` without one spawns nothing the engine can resolve. Both are
      // shape, so both hold here — unlike whether the scripts declare the name,
      // which only the renderer can answer.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...add, to: { position: [0, 0, 0], instance: 'ITFO_APPLE' } }],
      })).toThrow(/instance/);
      expect(() => assertApplyOpsRequest({
        ops: [{ ...add, to: { position: [0, 0, 0], class: 'oCItem' } }],
      })).toThrow(/instance/);
    });

    it('refuses an instance that could not be a Daedalus symbol', () => {
      // The strongest statement a process with no semantic model can make, and
      // the same one `SetVobClassProp` already makes — the main process holds no
      // item index and a world may be edited with no script project open.
      for (const bad of ['1TFO', 'IT FO', 'ITFO-APPLE', '', 7]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...add, to: { position: [0, 0, 0], class: 'oCItem', instance: bad } }],
        })).toThrow(/instance/);
      }
    });

    it('checks the matrix and the box it is given', () => {
      expect(() => assertApplyOpsRequest({
        ops: [{ ...add, to: { position: [0, 0, 0], rotation: [1, 2, 3] } }],
      })).toThrow(/rotation/);
      expect(() => assertApplyOpsRequest({
        ops: [{ ...add, to: { position: [0, 0, 0], bbox: [1, 2, 3] } }],
      })).toThrow(/bbox/);
    });
  });

  describe('a reparent', () => {
    // The op the scene tree's drag and drop sends. It is the first op with no
    // top-level `path` — a move has two ends and carries one on each side — and
    // that is exactly what a validator written around `op.path` refuses.
    const reparent = {
      op: 'ReparentVob',
      vob: 5,
      from: { path: '2/1', parentPath: '2', slot: 1 },
      to: { path: '7/0', parentPath: '7', slot: 0 },
    };

    it('is accepted, and so is its inverse', () => {
      expect(() => assertApplyOpsRequest({ ops: [reparent] })).not.toThrow();
      expect(() => assertApplyOpsRequest({
        ops: [{ ...reparent, from: reparent.to, to: reparent.from }],
      })).not.toThrow();
    });

    it('is accepted with a null parent — a VOB promoted to a root', () => {
      expect(() => assertApplyOpsRequest({
        ops: [{ ...reparent, to: { path: '9', parentPath: null, slot: 9 } }],
      })).not.toThrow();
    });

    it('rejects a side that is not a slot', () => {
      for (const bad of [null, '2/1', { path: '2/1', slot: 1 }, { parentPath: '2', slot: 1 }]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...reparent, to: bad }] })).toThrow(/to/);
        expect(() => assertApplyOpsRequest({ ops: [{ ...reparent, from: bad }] })).toThrow(/from/);
      }
    });

    it('rejects paths that are not slot indices, on either side', () => {
      // Both reach C++ and address the VOB tree with it — `to.parentPath` is
      // where the subtree lands, and a bad one moves the wrong VOB.
      for (const bad of ['', '/', '0//2', 'a/b', '0/2/', 3, null]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...reparent, to: { ...reparent.to, path: bad } }],
        })).toThrow(/path/);
      }
      for (const bad of ['', '/', '0//2', 'a/b', 3]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...reparent, to: { ...reparent.to, parentPath: bad } }],
        })).toThrow(/parentPath/);
      }
    });

    it('rejects a slot that is not a non-negative integer', () => {
      for (const bad of [-1, 1.5, '0', NaN, null]) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...reparent, to: { ...reparent.to, slot: bad } }],
        })).toThrow(/slot/);
      }
    });
  });

  describe('a delete', () => {
    // It carries a `vob` and a `path` and nothing else — which makes it the one
    // op where an extra field is the interesting case: a `from` on it would be
    // somebody constructing an `AddVob`-shaped delete, and that shape means
    // "this op describes the VOB completely". Its real inverse describes nothing
    // either (§7), so that stays true now that it has one.
    const remove = { op: 'DeleteVob', vob: 5, path: '2/1' };

    it('is accepted with just a vob and a path', () => {
      expect(() => assertApplyOpsRequest({ ops: [remove] })).not.toThrow();
    });

    it('is accepted for a root', () => {
      expect(() => assertApplyOpsRequest({ ops: [{ ...remove, vob: 0, path: '0' }] }))
        .not.toThrow();
    });

    it('rejects a path that is not slot indices', () => {
      for (const bad of ['', '/', '0//2', 'a/b', '2/1/', 3, null, undefined]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...remove, path: bad }] })).toThrow(/path/);
      }
    });

    it('rejects a vob that is not a non-negative integer', () => {
      for (const bad of [-1, 1.5, '0', NaN, null, undefined]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...remove, vob: bad }] })).toThrow(/vob/);
      }
    });

    it('rejects anything beyond the address it is allowed to carry', () => {
      // The op describes nothing it removed, by decision, and a delete that
      // arrived carrying a `from` is either a mislabelled `AddVob` or something
      // reaching for an inverse built out of fields. Either way the honest
      // answer is a refusal at the boundary rather than a field the writer
      // silently ignores.
      for (const extra of ['from', 'to', 'parentPath', 'fromBbox']) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...remove, [extra]: null }] }))
          .toThrow(new RegExp(extra));
      }
    });

    it('crosses this boundary as a delete, never as its own inverse', () => {
      // `AddVob`'s rule turned the other way up (§7). The restore is a real
      // direction — `writeOp` sends it to `restoreVob` — but it is built by
      // `invertOp` off the main process's own undo stack and is not a request.
      // Arriving here it would be an insert at an index from the renderer: the
      // one VOB call that renumbers on purpose, to put back a subtree nothing in
      // this process saw deleted. And the subtree it restores is held by the
      // binding, so there is nothing a caller could send that would say *which*.
      expect(() => assertApplyOpsRequest({
        ops: [{ op: 'RestoreVob', vob: 5, path: '2/1' }],
      })).toThrow(/RestoreVob is a delete's inverse/);
    });

    it('names a RestoreVob rather than calling it unknown', () => {
      // A refused op and a typo are different facts, and the message is the
      // only place the difference shows.
      expect(() => assertApplyOpsRequest({
        ops: [{ op: 'RestoreVob', vob: 5, path: '2/1' }],
      })).not.toThrow(/unknown op/);
      expect(() => assertApplyOpsRequest({
        ops: [{ op: 'RestoreVobb', vob: 5, path: '2/1' }],
      })).toThrow(/unknown op/);
    });
  });

  describe('a waypoint turn', () => {
    // #423. The same address and the same guard as the move, so it shares that
    // branch — which is only true while its two sides are also three numbers.
    // A direction is one, and this is what says so at the boundary.
    const turn = {
      op: 'TurnWaypoint', waypoint: 12, name: 'WP_CITY_01',
      from: [0, 0, 1], to: [1, 0, 0],
    };

    it('is accepted carrying no vob and no path at all', () => {
      expect(() => assertApplyOpsRequest({ ops: [turn] })).not.toThrow();
    });

    it('rejects a missing name, and a side that is not three finite numbers', () => {
      expect(() => assertApplyOpsRequest({ ops: [{ ...turn, name: undefined }] })).toThrow(/name/);
      for (const bad of [undefined, null, [1, 2], [1, 2, 'x'], [1, 2, NaN]]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...turn, to: bad }] }))
          .toThrow(/to must be three finite numbers/);
        expect(() => assertApplyOpsRequest({ ops: [{ ...turn, from: bad }] }))
          .toThrow(/from must be three finite numbers/);
      }
    });
  });

  describe('a waypoint move', () => {
    // The first op that is not about a VOB at all. A reparent got as far as
    // needing to sit before the `path` check; this one carries neither `path`
    // nor `vob`, so it has to sit before the `vob` check as well — and the
    // failure of getting that wrong is not a refusal the caller can read, it is
    // a message about a field the op has no business having.
    const move = {
      op: 'MoveWaypoint', waypoint: 12, name: 'WP_CITY_01',
      from: [1, 2, 3], to: [4, 5, 6],
    };

    it('is accepted carrying no vob and no path at all', () => {
      expect(() => assertApplyOpsRequest({ ops: [move] })).not.toThrow();
    });

    it('is accepted alongside a VOB op in one batch', () => {
      // Neither structural nor renumbering, so it may share a batch — and the
      // validator must not be the layer that decides otherwise.
      expect(() => assertApplyOpsRequest({
        ops: [move, { op: 'MoveVob', vob: 3, path: '0/1', from: [0, 0, 0], to: [1, 1, 1] }],
      })).not.toThrow();
    });

    it('rejects a waypoint index that is not a non-negative integer', () => {
      for (const bad of [-1, 1.5, '0', NaN, null, undefined]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...move, waypoint: bad }] }))
          .toThrow(/waypoint/);
      }
    });

    it('rejects a missing name — the guard is not an optional extra', () => {
      // Without it the op addresses a waypoint by a bare index, and a stale
      // index always resolves to a waypoint rather than to nothing.
      for (const bad of [undefined, null, 12, {}]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...move, name: bad }] })).toThrow(/name/);
      }
    });

    it('rejects a side that is not three finite numbers', () => {
      for (const bad of [[1, 2], [1, 2, 3, 4], [1, 2, NaN], [1, 2, Infinity], '1,2,3', null]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...move, to: bad }] })).toThrow(/to/);
        expect(() => assertApplyOpsRequest({ ops: [{ ...move, from: bad }] })).toThrow(/from/);
      }
    });
  });

  describe('a waypoint rename', () => {
    // The second waynet op, and it carries no `vob` and no `path` either — so
    // it shares the waypoint branch's placement and needs its own shape check:
    // the two sides are *names* here, and a move's three-number check would
    // refuse every one of them.
    const rename = { op: 'RenameWaypoint', waypoint: 12, from: 'WP_CITY_01', to: 'WP_CITY_02' };

    it('is accepted carrying no vob and no path at all', () => {
      expect(() => assertApplyOpsRequest({ ops: [rename] })).not.toThrow();
    });

    it('rejects a waypoint index that is not a non-negative integer', () => {
      for (const bad of [-1, 1.5, '0', NaN, null, undefined]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...rename, waypoint: bad }] }))
          .toThrow(/waypoint/);
      }
    });

    it('rejects a side that is not a string — `from` is the guard here', () => {
      for (const bad of [undefined, null, 12, {}, ['WP']]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...rename, from: bad }] })).toThrow(/from/);
        expect(() => assertApplyOpsRequest({ ops: [{ ...rename, to: bad }] })).toThrow(/to/);
      }
    });

    it('rejects an empty new name', () => {
      // A waypoint with no name cannot be addressed by the index+name pair at
      // all — the guard every waynet op stands on would have nothing to check.
      expect(() => assertApplyOpsRequest({ ops: [{ ...rename, to: '' }] })).toThrow(/to/);
    });
  });

  describe('a waypoint add', () => {
    // The third waynet op (§16.7, W2), and the first with a *nullable* side:
    // null means "not in the waynet", so one shape covers both the append and
    // the removal its inverse is. The name is at the top level rather than on a
    // side, because it describes the one waypoint the op is about whichever
    // direction it runs.
    const add = { op: 'AddWaypoint', waypoint: 12, name: 'FP_ADDED', from: null, to: [1, 2, 3] };

    it('is accepted carrying no vob and no path at all', () => {
      expect(() => assertApplyOpsRequest({ ops: [add] })).not.toThrow();
      expect(() => assertApplyOpsRequest({ ops: [{ ...add, from: [1, 2, 3], to: null }] }))
        .not.toThrow();
    });

    it('rejects a waypoint index that is not a non-negative integer', () => {
      for (const bad of [-1, 1.5, '0', NaN, null, undefined]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...add, waypoint: bad }] }))
          .toThrow(/waypoint/);
      }
    });

    it('rejects a name that is not a non-empty string', () => {
      for (const bad of [undefined, null, 12, '', {}]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...add, name: bad }] })).toThrow(/name/);
      }
    });

    it('rejects a side that is neither null nor three finite numbers', () => {
      for (const bad of [[1, 2], [1, 2, 3, 4], [1, 2, NaN], '1,2,3', 3]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...add, to: bad }] })).toThrow(/to/);
        expect(() => assertApplyOpsRequest({ ops: [{ ...add, from: bad, to: null }] }))
          .toThrow(/from/);
      }
    });

    it('rejects an op that is in the waynet on both sides, or on neither', () => {
      // Exactly one side is null: an add puts a waypoint where there was none,
      // and its inverse takes it away again. Both sides filled describes no
      // edit, and neither describes nothing at all — and both would reach the
      // binding as an append nobody asked for.
      expect(() => assertApplyOpsRequest({ ops: [{ ...add, from: [4, 5, 6] }] }))
        .toThrow(/exactly one/);
      expect(() => assertApplyOpsRequest({ ops: [{ ...add, to: null }] })).toThrow(/exactly one/);
    });
  });

  describe('a waypoint edge', () => {
    // The fourth waynet op (§16.7, W3), and the first with *two* endpoints: an
    // edge is a pair of waypoints, so each end carries the index+name pair the
    // other three carry once. Its sides are booleans — whether the edge is
    // there — which is what lets one shape be both the join and its undo.
    const edge = {
      op: 'SetWaypointEdge',
      a: 3, aName: 'WP_A', b: 12, bName: 'WP_B', from: false, to: true,
    };

    it('is accepted carrying no vob and no path at all', () => {
      expect(() => assertApplyOpsRequest({ ops: [edge] })).not.toThrow();
      expect(() => assertApplyOpsRequest({ ops: [{ ...edge, from: true, to: false }] }))
        .not.toThrow();
    });

    it('rejects an endpoint index that is not a non-negative integer', () => {
      for (const bad of [-1, 1.5, '0', NaN, null, undefined]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...edge, a: bad }] })).toThrow(/a must be/);
        expect(() => assertApplyOpsRequest({ ops: [{ ...edge, b: bad }] })).toThrow(/b must be/);
      }
    });

    it('rejects an endpoint name that is not a string', () => {
      // The guard each bare index needs, on both ends: a stale index always
      // resolves to *a* waypoint, so an edge made without one is an edge
      // between whichever two the indices now name.
      for (const bad of [undefined, null, 12, {}]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...edge, aName: bad }] }))
          .toThrow(/aName/);
        expect(() => assertApplyOpsRequest({ ops: [{ ...edge, bName: bad }] }))
          .toThrow(/bName/);
      }
    });

    it('rejects a waypoint joined to itself', () => {
      expect(() => assertApplyOpsRequest({ ops: [{ ...edge, b: 3, bName: 'WP_A' }] }))
        .toThrow(/itself/);
    });

    it('rejects sides that are not one boolean each, or that agree', () => {
      // Both sides the same describes no edit — and would reach the binding as
      // a join or an unjoin nobody asked for.
      for (const bad of [undefined, null, 0, 'true']) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...edge, to: bad }] })).toThrow(/to/);
        expect(() => assertApplyOpsRequest({ ops: [{ ...edge, from: bad }] })).toThrow(/from/);
      }
      expect(() => assertApplyOpsRequest({ ops: [{ ...edge, from: true }] }))
        .toThrow(/exactly one/);
      expect(() => assertApplyOpsRequest({ ops: [{ ...edge, to: false }] }))
        .toThrow(/exactly one/);
    });
  });

  describe('a waypoint delete', () => {
    // The fifth waynet op (§16.7, W4). It stopped being a barrier when it gained
    // an inverse (§7), so it now carries the waypoint on the side that
    // exists — and the direction is what this boundary is exhaustive about: the
    // restore is the one waynet call that renumbers on purpose, and it is built
    // in the main process off the undo stack, never asked for from here.
    const record = {
      position: [1, 2, 3],
      direction: [0, 0, 1],
      waterDepth: 0,
      underWater: false,
      freePoint: true,
      edges: [{ waypoint: 4, name: 'WP_CITY_02' }],
    };
    const remove = {
      op: 'DeleteWaypoint', waypoint: 12, name: 'WP_CITY_01', from: record, to: null,
    };

    it('is accepted carrying no vob and no path at all', () => {
      expect(() => assertApplyOpsRequest({ ops: [remove] })).not.toThrow();
      expect(() => assertApplyOpsRequest({ ops: [{ ...remove, waypoint: 0 }] })).not.toThrow();
      expect(() => assertApplyOpsRequest({
        ops: [{ ...remove, from: { ...record, edges: [] } }],
      })).not.toThrow();
    });

    it('rejects a waypoint that is not a non-negative integer', () => {
      for (const bad of [-1, 1.5, '0', NaN, null, undefined]) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...remove, waypoint: bad }] }))
          .toThrow(/waypoint/);
      }
    });

    it('rejects a missing or empty name', () => {
      // The guard the bare index needs: a stale index resolves to *a* waypoint
      // and this op deletes it.
      for (const bad of [undefined, null, 12, {}, '']) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...remove, name: bad }] })).toThrow(/name/);
      }
    });

    it('rejects the restore direction, which is the main process\'s to build', () => {
      // `AddVob`'s rule the other way up. An insert at an index arriving from the
      // renderer would renumber the waynet to put back a waypoint nothing here
      // saw deleted, with an edge list nothing here can check.
      expect(() => assertApplyOpsRequest({
        ops: [{ ...remove, from: null, to: record }],
      })).toThrow(/restore/);
      expect(() => assertApplyOpsRequest({ ops: [{ ...remove, to: record }] }))
        .toThrow(/to must be null/);
      expect(() => assertApplyOpsRequest({ ops: [{ ...remove, from: null }] }))
        .toThrow(/restore/);
    });

    it('rejects a record that is not a whole waypoint', () => {
      // Every field goes straight into a `WayPoint` the next save writes, so
      // each one is checked here rather than left to the binding.
      const broken: Array<Record<string, unknown>> = [
        { position: [1, 2] }, { position: 'here' },
        { direction: null }, { direction: [Infinity, 0, 0] },
        { waterDepth: 1.5 }, { waterDepth: '0' },
        { underWater: 'yes' }, { freePoint: null },
        { edges: null }, { edges: [3] },
        { edges: [{ waypoint: -1, name: 'WP' }] },
        { edges: [{ waypoint: 1.5, name: 'WP' }] },
        { edges: [{ waypoint: 1, name: '' }] },
        { edges: [{ waypoint: 1 }] },
      ];
      for (const change of broken) {
        expect(() => assertApplyOpsRequest({
          ops: [{ ...remove, from: { ...record, ...change } }],
        })).toThrow(/Invalid op/);
      }
      expect(() => assertApplyOpsRequest({ ops: [{ ...remove, from: 'a waypoint' }] }))
        .toThrow(/record must be an object/);
    });

    it('rejects anything beyond the address and the two sides', () => {
      for (const extra of ['vob', 'path']) {
        expect(() => assertApplyOpsRequest({ ops: [{ ...remove, [extra]: null }] }))
          .toThrow(new RegExp(extra));
      }
    });
  });
});

describe('assertAppendInsertNpcRequest', () => {
  const good = {
    filePath: 'C:/proj/Startup.d',
    functionName: 'STARTUP_NewWorld',
    npcInstance: 'BAU_900_Lobart',
    spawnPoint: 'NW_FARM1_LOBART',
  };

  it('accepts a well-formed request', () => {
    expect(() => assertAppendInsertNpcRequest(good)).not.toThrow();
  });

  it('rejects a non-object', () => {
    expect(() => assertAppendInsertNpcRequest('Startup.d')).toThrow(/appendInsertNpc/i);
    expect(() => assertAppendInsertNpcRequest(null)).toThrow(/appendInsertNpc/i);
  });

  it('rejects a missing or empty field', () => {
    for (const key of Object.keys(good)) {
      expect(() => assertAppendInsertNpcRequest({ ...good, [key]: '' })).toThrow(new RegExp(key));
      expect(() => assertAppendInsertNpcRequest({ ...good, [key]: 7 })).toThrow(new RegExp(key));
    }
  });

  it('rejects an INIT_ function: spawns belong in STARTUP_', () => {
    expect(() => assertAppendInsertNpcRequest({ ...good, functionName: 'init_NewWorld' })).toThrow(/INIT_/);
  });

  it('rejects an instance that is not an identifier and a waypoint that would break the string literal', () => {
    expect(() => assertAppendInsertNpcRequest({ ...good, npcInstance: 'BAU 900' })).toThrow(/npcInstance/);
    expect(() => assertAppendInsertNpcRequest({ ...good, npcInstance: 'X);Wld_InsertNpc(Y' })).toThrow(/npcInstance/);
    expect(() => assertAppendInsertNpcRequest({ ...good, spawnPoint: 'WP"' })).toThrow(/spawnPoint/);
    expect(() => assertAppendInsertNpcRequest({ ...good, spawnPoint: 'WP\nX' })).toThrow(/spawnPoint/);
  });
});

describe('assertNpcApplyEditsRequest', () => {
  const ok = (edits: unknown[]) => ({ sourceText: 'instance A (C_Npc) {};', edits });

  it('accepts each edit op', () => {
    expect(() => assertNpcApplyEditsRequest(ok([
      { op: 'set', field: 'guild', value: 'GIL_SLD' },
      { op: 'set', field: 'attribute', index: 'ATR_STRENGTH', value: '50' },
      { op: 'remove', field: 'flags' },
      { op: 'setCall', name: 'B_SetNpcVisual', args: ['self', 'MALE', '"Hum_Head_Bald"'] },
      { op: 'removeCall', name: 'EquipItem' },
    ]))).not.toThrow();
  });

  it('accepts an occurrence on a call edit, and addCall', () => {
    expect(() => assertNpcApplyEditsRequest(ok([
      { op: 'setCall', name: 'EquipItem', occurrence: 1, args: ['self', 'ItRw_Sld_Bow'] },
      { op: 'removeCall', name: 'EquipItem', occurrence: 0 },
      { op: 'addCall', name: 'EquipItem', args: ['self', 'ItMw_1h_Sld_Sword'] },
    ]))).not.toThrow();
  });

  it('refuses an occurrence that is not a non-negative integer, and addCall without args', () => {
    expect(() => assertNpcApplyEditsRequest(ok([{ op: 'removeCall', name: 'F', occurrence: -1 }]))).toThrow(/occurrence/);
    expect(() => assertNpcApplyEditsRequest(ok([{ op: 'removeCall', name: 'F', occurrence: 1.5 }]))).toThrow(/occurrence/);
    expect(() => assertNpcApplyEditsRequest(ok([{ op: 'setCall', name: 'F', occurrence: '1', args: ['a'] }]))).toThrow(/occurrence/);
    expect(() => assertNpcApplyEditsRequest(ok([{ op: 'addCall', name: 'F' }]))).toThrow(/args/);
  });

  it('refuses a missing source or a non-array edit list', () => {
    expect(() => assertNpcApplyEditsRequest({ edits: [] })).toThrow(/sourceText/);
    expect(() => assertNpcApplyEditsRequest({ sourceText: 'x', edits: {} })).toThrow(/edits/);
  });

  it('refuses an unknown op', () => {
    expect(() => assertNpcApplyEditsRequest(ok([{ op: 'rename', field: 'x' }]))).toThrow(/op/);
  });

  it('refuses a field, index or call name that is not an identifier', () => {
    expect(() => assertNpcApplyEditsRequest(ok([{ op: 'set', field: 'a b', value: '1' }]))).toThrow(/field/);
    expect(() => assertNpcApplyEditsRequest(ok([{ op: 'remove', field: 'x', index: '1]' }]))).toThrow(/index/);
    expect(() => assertNpcApplyEditsRequest(ok([{ op: 'removeCall', name: 'x()' }]))).toThrow(/name/);
  });

  // A value is an expression the user typed, but one that breaks the line
  // would let a single field edit write more than its own statement.
  it('refuses a value or argument that is empty or spans lines', () => {
    expect(() => assertNpcApplyEditsRequest(ok([{ op: 'set', field: 'level', value: '' }]))).toThrow(/value/);
    expect(() => assertNpcApplyEditsRequest(ok([{ op: 'set', field: 'level', value: '1;\nx = 2' }]))).toThrow(/value/);
    expect(() => assertNpcApplyEditsRequest(ok([{ op: 'setCall', name: 'F', args: ['a', 3] }]))).toThrow(/args/);
    expect(() => assertNpcApplyEditsRequest(ok([{ op: 'setCall', name: 'F', args: ['a\rb'] }]))).toThrow(/args/);
  });
});

// #264: the lines "Update OUs" writes come from the renderer. A line break in a
// subtitle would end the ASCII entry early and a NUL would end the BINARY
// string early — either one corrupts every entry after it in the file the game
// loads, so the shape is refused here.
describe('assertOutputUnitLines', () => {
  it('accepts voice ids with their subtitles, empty text included', () => {
    expect(() => assertOutputUnitLines([
      { name: 'DIA_Harald_Hello_15_00', text: 'Nun: 10 Erz = 1 Gold, „klar“?' },
      { name: 'DIA_X_00', text: '' },
    ])).not.toThrow();
  });

  it.each([
    ['not an array', { name: 'DIA_X_00', text: 'x' }],
    ['a line that is not an object', ['DIA_X_00']],
    ['an id that is not a voice id', [{ name: '../OU.BIN', text: 'x' }]],
    ['a subtitle with a line break', [{ name: 'DIA_X_00', text: 'eins\nzwei' }]],
    ['a subtitle with a carriage return', [{ name: 'DIA_X_00', text: 'eins\rzwei' }]],
    ['a subtitle with a NUL', [{ name: 'DIA_X_00', text: 'eins\u0000zwei' }]],
    ['a subtitle that is not a string', [{ name: 'DIA_X_00', text: 3 }]],
  ])('refuses %s', (_what, lines) => {
    expect(() => assertOutputUnitLines(lines)).toThrow(/project:updateOutputUnits/);
  });
});

describe('assertIndexFileRequest', () => {
  // The layouts cross from the renderer because a wrapper lives in another
  // file than the routine that calls it; each is a set of argument positions.
  const layout = { startH: 0, startM: 1, stopH: 2, stopM: 3, waypoint: 4 };

  it('accepts a path and layouts of non-negative integer positions', () => {
    expect(() => assertIndexFileRequest({
      filePath: '/p/Rtn.d',
      layouts: { TA_SIT: layout, TA: { startH: 1, stopH: 2, waypoint: 4 } },
    })).not.toThrow();
  });

  it.each([
    ['no path', { layouts: {} }],
    ['an empty path', { filePath: '', layouts: {} }],
    ['layouts that are not an object', { filePath: '/p/Rtn.d', layouts: [] }],
    ['a callee that is not an identifier', { filePath: '/p/Rtn.d', layouts: { 'TA SIT': layout } }],
    ['a missing position', { filePath: '/p/Rtn.d', layouts: { TA_SIT: { startH: 0, stopH: 2 } } }],
    ['a negative position', { filePath: '/p/Rtn.d', layouts: { TA_SIT: { ...layout, waypoint: -1 } } }],
    ['a fractional position', { filePath: '/p/Rtn.d', layouts: { TA_SIT: { ...layout, startM: 1.5 } } }],
  ])('refuses %s', (_label, request) => {
    expect(() => assertIndexFileRequest(request)).toThrow(/project:indexFile/);
  });
});

describe('assertWorldMeshCheckRequest (#537)', () => {
  it('accepts the open world bounds, or null with nothing to compare', () => {
    expect(() => assertWorldMeshCheckRequest({ current: [-1, -1, -1, 1, 1, 1] })).not.toThrow();
    expect(() => assertWorldMeshCheckRequest({ current: null })).not.toThrow();
  });

  it('rejects anything but six finite numbers', () => {
    expect(() => assertWorldMeshCheckRequest({ current: [1, 2, 3] })).toThrow(/six finite/);
    expect(() => assertWorldMeshCheckRequest({ current: [0, 0, 0, 1, 1, Infinity] })).toThrow(/six finite/);
    expect(() => assertWorldMeshCheckRequest({})).toThrow(/six finite/);
    expect(() => assertWorldMeshCheckRequest('C:/world.3ds')).toThrow(/plain object/);
  });
});
