import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import WorldMeshHandoffDialog, { findingText } from '../src/renderer/components/world/WorldMeshHandoffDialog';

/** The hand-off's guard and its wording (#537): Spacer starts from the file on
 *  disk, so the editor does not hand off a world with edits not saved. */
beforeEach(() => {
  (window as unknown as { editorAPI: unknown }).editorAPI = { onGmbtSpacerFailed: () => () => undefined };
});

const renderDialog = (unsavedEdits: boolean) => render(
  <WorldMeshHandoffDialog
    open
    onClose={() => undefined}
    worldPath="C:/mod/gmbt/Worlds/NEWWORLD.ZEN"
    currentBbox={[-1, -1, -1, 1, 1, 1]}
    unsavedEdits={unsavedEdits}
    onReopen={async () => true}
  />,
);

describe('WorldMeshHandoffDialog', () => {
  it('will not start while the world has unsaved edits, and says why', () => {
    renderDialog(true);
    expect(screen.getByTestId('world-mesh-handoff-unsaved')).toHaveTextContent('Save the world first');
    expect(screen.getByTestId('world-mesh-handoff-choose')).toBeDisabled();
  });

  it('starts once the world is saved', () => {
    renderDialog(false);
    expect(screen.queryByTestId('world-mesh-handoff-unsaved')).toBeNull();
    expect(screen.getByTestId('world-mesh-handoff-choose')).toBeEnabled();
  });

  it('puts distances in metres, as a modder reads them', () => {
    expect(findingText({ kind: 'offset-mismatch', severity: 'warning', distance: 1500, diagonal: 30000 }))
      .toContain('15.0 m from the old one\'s (the old mesh spans 300.0 m)');
  });
});
