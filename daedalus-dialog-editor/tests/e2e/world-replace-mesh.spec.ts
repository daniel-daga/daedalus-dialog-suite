import { test, expect, Page } from '@playwright/test';
import { resolve } from 'node:path';
import { viteFsUrl } from '../viteFsUrl';

/**
 * "Replace mesh…" (#419, architecture/level-editor.md §9) in the browser mock harness:
 * the button, the dialog, the order import → compile → write, and what the
 * dialog says afterwards. Main's file dialog, the copy and GMBT are mocked —
 * CI has neither GMBT nor Windows — so this covers the renderer's half;
 * `meshImport.test.ts` covers the copy against real files.
 */

async function openWorldWithBarrel(page: Page) {
  await page.goto('/');
  await expect(page.getByText('Welcome to Dandelion')).toBeVisible();
  await page.evaluate(() => {
    localStorage.setItem('mockapi_file_project/world.d', '// empty\n');
    localStorage.setItem(
      'recent_projects',
      JSON.stringify([{ path: 'project', name: 'project', lastOpened: Date.now() }]),
    );
  });
  page.on('dialog', async (dialog) => {
    if (dialog.message().includes('project folder path')) await dialog.accept('project');
    else await dialog.dismiss();
  });
  await page.getByRole('button', { name: /Open Project/i }).first().click();
  await page.getByTestId('world-toggle').click();

  await page.evaluate(async (fixturePath) => {
    const { SUMMARY, vobIndex, BASE_PROPS } = await import(/* @vite-ignore */ fixturePath);
    const api = (window as unknown as { editorAPI: Record<string, unknown> }).editorAPI;
    const calls: string[] = [];
    const written: unknown[] = [];
    (window as unknown as { replaceMeshLog: unknown }).replaceMeshLog = { calls, written };
    api.listWorlds = async () => [{ path: SUMMARY.worldPath, name: 'NewWorld.zen', source: 'C:/Gothic', isDefault: false }];
    api.openWorld = async () => ({ ...SUMMARY, assetSources: [], vobIndex: vobIndex([[0, 0, 0]], 'zCVob', undefined, ['BARREL'], ['BARREL.3DS']) });
    api.getWorldMesh = async () => ({ groups: [], bbox: SUMMARY.bbox });
    api.getWorldVisuals = async () => ({ visuals: [], decals: { groups: [], count: 0 }, stats: {
      visualsSeen: 0, visualsResolved: 0, vobsPlaced: 0, instancedDrawGroups: 0,
      levelCompos: 0, unresolvedByType: {}, unresolved: [],
    } });
    api.getWorldItemInstances = async () => ({ vobs: [], instances: [] });
    api.getVobProps = async () => ({ class: 'zCVob', ...BASE_PROPS });
    api.getWorldPortalFindings = async () => [];
    api.getVobFolders = async () => ({ folders: [] });
    api.getWorldHistoryDepth = async () => ({ undo: written.length, redo: 0 });
    api.listWorldAssets = async () => [];
    api.resolveWorldAssets = async (names: string[]) => names.map(() => null);
    api.getVisualBounds = async () => { calls.push('bounds'); return [-50, 0, -50, 50, 80, 50]; };
    api.importWorldMesh = async () => {
      calls.push('import');
      return { visual: 'NW_CRATE.3DS', copied: ['C:/mod/assets/Meshes/NW_CRATE.3DS'], missingTextures: [] };
    };
    api.compileWorldAssets = async () => { calls.push('compile'); };
    api.applyWorldOps = async (ops: unknown[]) => { calls.push('apply'); written.push(...ops); };
  }, viteFsUrl(resolve(__dirname, '../worldFixtures.ts')));

  await page.getByTestId('world-open').click();
  await page.getByTestId('world-picker-entry-NewWorld.zen').click();
  await page.getByRole('treeitem').filter({ hasText: 'BARREL' }).click();
}

test.describe('Replace mesh… (#419)', () => {
  test('imports, compiles and gives the new mesh to the selected VOB', async ({ page }) => {
    await openWorldWithBarrel(page);
    await page.getByTestId('world-panel-assets').click();

    await page.getByTestId('world-asset-replace-mesh').click();
    const dialog = page.getByTestId('world-asset-replace-mesh-dialog');
    await expect(dialog).toContainText('the 1 VOB selected');
    await page.getByTestId('world-asset-replace-mesh-confirm').click();

    const outcome = page.getByTestId('world-asset-replace-mesh-outcome');
    await expect(outcome).toContainText('NW_CRATE.3DS given to 1 VOB');
    const log = await page.evaluate(() => (window as unknown as {
      replaceMeshLog: { calls: string[]; written: Array<{ op: string; to: unknown }> };
    }).replaceMeshLog);
    // The bounds come from the compiled mesh, so they are read after GMBT.
    expect(log.calls).toEqual(['import', 'compile', 'bounds', 'apply']);
    expect(log.written).toEqual([expect.objectContaining({ op: 'SetVobProp', to: { visual: 'NW_CRATE.3DS' } })]);

    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
  });
});
