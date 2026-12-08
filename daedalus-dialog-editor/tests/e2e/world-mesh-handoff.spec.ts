import { test, expect, Page } from '@playwright/test';
import { resolve } from 'node:path';
import { viteFsUrl } from '../viteFsUrl';

/**
 * Replacing the world's mesh (#537, level-editor.md §16.46) in the browser mock
 * harness: the toolbar button, the check's report, the order check → import →
 * compile, Spacer's steps, the launch and the reopen; and the light-bake
 * notice after a light edit. Main's file dialog, the copy, GMBT and Spacer are
 * mocked — CI has none of them — so this covers the renderer's half;
 * `worldMeshHandoff.test.ts` covers the check and the plan against real files.
 */

async function openWorld(page: Page, vobClass: string) {
  await page.goto('/');
  await expect(page.getByText('Welcome to Dandelion')).toBeVisible();
  await page.evaluate(() => {
    localStorage.setItem('mockapi_file_project/world.d', '// empty\n');
    localStorage.setItem(
      'recent_projects',
      JSON.stringify([{ path: 'project', name: 'project', lastOpened: Date.now() }]),
    );
    // A GMBT project folder, which is what enables the hand-off.
    const api = (window as unknown as { editorAPI: Record<string, (...args: unknown[]) => Promise<unknown>> }).editorAPI;
    const load = api.loadProjectConfig;
    api.loadProjectConfig = async (...args: unknown[]) => ({
      ...(await load.apply(api, args) as Record<string, unknown>), gmbtProjectDir: 'C:/mod/gmbt',
    });
  });
  page.on('dialog', async (dialog) => {
    if (dialog.message().includes('project folder path')) await dialog.accept('project');
    else await dialog.dismiss();
  });
  await page.getByRole('button', { name: /Open Project/i }).first().click();
  await page.getByTestId('world-toggle').click();

  await page.evaluate(async ({ fixturePath, cls }) => {
    const { SUMMARY, vobIndex, BASE_PROPS } = await import(/* @vite-ignore */ fixturePath);
    const api = (window as unknown as { editorAPI: Record<string, unknown> }).editorAPI;
    const calls: string[] = [];
    (window as unknown as { handoffLog: string[] }).handoffLog = calls;
    api.listWorlds = async () => [{ path: SUMMARY.worldPath, name: 'NewWorld.zen', source: 'C:/Gothic', isDefault: false }];
    api.openWorld = async () => {
      calls.push('open');
      return { ...SUMMARY, assetSources: [], vobIndex: vobIndex([[0, 0, 0]], cls, undefined, ['LIGHT_01'], ['']) };
    };
    api.getWorldMesh = async () => ({ groups: [], bbox: SUMMARY.bbox });
    api.getWorldVisuals = async () => ({ visuals: [], decals: { groups: [], count: 0 }, stats: {
      visualsSeen: 0, visualsResolved: 0, vobsPlaced: 0, instancedDrawGroups: 0,
      levelCompos: 0, unresolvedByType: {}, unresolved: [],
    } });
    api.getWorldItemInstances = async () => ({ vobs: [], instances: [] });
    api.getVobProps = async () => ({ class: cls, ...BASE_PROPS });
    api.getWorldPortalFindings = async () => [];
    api.getVobFolders = async () => ({ folders: [] });
    api.getWorldHistoryDepth = async () => ({ undo: 0, redo: 0 });
    api.applyWorldOps = async () => undefined;
    api.checkWorldMeshExport = async (request: { current: unknown }) => {
      calls.push(`check:${Array.isArray(request.current) ? 'bbox' : 'none'}`);
      return {
        files: ['NEWWORLD_PART1.3DS', 'NEWWORLD_PART2.3DS'],
        report: {
          bbox: [0, 0, 0, 1, 1, 1], objects: 2, triangles: 120000, portalMaterials: 3,
          findings: [{ kind: 'portal-material-malformed', severity: 'error', file: 'NEWWORLD_PART1.3DS', material: 'P:_' }],
        },
        assetDir: 'C:/mod/gmbt/mod', copies: 3, replaces: [], missingTextures: ['NW_ROCK.TGA'],
      };
    };
    api.importCheckedWorldMesh = async () => { calls.push('import'); return { copied: ['a', 'b', 'c'] }; };
    api.compileWorldAssets = async () => { calls.push('compile'); };
    api.startGmbtSpacer = async () => { calls.push('spacer'); };
  }, { fixturePath: viteFsUrl(resolve(__dirname, '../worldFixtures.ts')), cls: vobClass });

  await page.getByTestId('world-open').click();
  await page.getByTestId('world-picker-entry-NewWorld.zen').click();
  await expect(page.getByRole('treeitem').filter({ hasText: 'LIGHT_01' })).toBeVisible();
}

const log = (page: Page) => page.evaluate(() => (window as unknown as { handoffLog: string[] }).handoffLog);

test.describe('Replace world mesh (#537)', () => {
  test('checks the parts, imports and compiles them, hands off to Spacer and reopens the world', async ({ page }) => {
    await openWorld(page, 'zCVob');
    await page.getByTestId('world-replace-world-mesh').click();
    const dialog = page.getByTestId('world-mesh-handoff-dialog');
    await page.getByTestId('world-mesh-handoff-choose').click();

    // The report: what was read, what Spacer would drop silently.
    const report = page.getByTestId('world-mesh-handoff-report');
    await expect(report).toContainText('NEWWORLD_PART1.3DS, NEWWORLD_PART2.3DS: 2 objects, 120000 triangles, 3 portal materials');
    await expect(page.getByTestId('world-mesh-handoff-finding')).toContainText('portal material P:_');
    await expect(report).toContainText('NW_ROCK.TGA');
    // An error is the person's to weigh, not a refusal.
    const importButton = page.getByTestId('world-mesh-handoff-import');
    await expect(importButton).toHaveText('Import anyway');
    await importButton.click();

    const steps = page.getByTestId('world-mesh-handoff-steps');
    await expect(steps).toContainText('Open MESH: NEWWORLD_PART1.3DS; then File → Merge MESH for NEWWORLD_PART2.3DS');
    await expect(steps).toContainText('Compile Light');
    await page.getByTestId('world-mesh-handoff-spacer').click();
    await expect(page.getByTestId('world-mesh-handoff-spacer-started')).toBeVisible();

    await page.getByTestId('world-mesh-handoff-reopen').click();
    await expect(dialog).toBeHidden();
    expect(await log(page)).toEqual(['open', 'check:bbox', 'import', 'compile', 'spacer', 'open']);
  });

  test('says a light edit leaves the bake stale until Spacer compiles light again', async ({ page }) => {
    await openWorld(page, 'zCVobLight');
    await page.getByRole('treeitem').filter({ hasText: 'LIGHT_01' }).click();
    await expect(page.getByTestId('world-prop-position-y-input')).toHaveValue('0');
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await page.keyboard.press('Control+PageUp');
    await expect(page.getByTestId('world-prop-position-y-input')).toHaveValue('0.1');

    const notice = page.getByTestId('world-light-stale');
    await expect(notice).toContainText('Compile Light');
    await notice.getByRole('button', { name: /close/i }).click();
    await expect(notice).toBeHidden();
  });

  test('says nothing about the bake when what moved is not a light', async ({ page }) => {
    await openWorld(page, 'zCVob');
    await page.getByRole('treeitem').filter({ hasText: 'LIGHT_01' }).click();
    await expect(page.getByTestId('world-prop-position-y-input')).toHaveValue('0');
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await page.keyboard.press('Control+PageUp');
    await expect(page.getByTestId('world-prop-position-y-input')).toHaveValue('0.1');
    await expect(page.getByTestId('world-light-stale')).toHaveCount(0);
  });
});
