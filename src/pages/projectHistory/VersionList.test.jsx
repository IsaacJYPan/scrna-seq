import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import VersionList from './VersionList';

const version = (id, parentObjId, changes) => ({
  id, parentObjId, timestamp: '2026-12-01T10:00:00Z', metadata: { source: 'checkpoint.save.v1', summary: { changes } },
});

describe('the versions of a dataset', () => {
  it('shows what each one changed, what was run on it, and opens an earlier one', () => {
    const onOpen = vi.fn();
    const onFork = vi.fn();
    const checkpoint = { id: 'artifact_1' };
    render(<VersionList onOpen={onOpen} canFork onFork={onFork} onOpenFork={vi.fn()}
      selectedId="ao_2" checkpointFor={(id) => (id === 'ao_1' ? checkpoint : null)}
      versions={[version('ao_2', 'ao_1', { labelsAdded: ['cell_type'] }), version('ao_1', null, {})]}
      runs={[{ analysisObjectId: 'ao_1', status: 'completed', jobType: 'deg.find_markers.v1' },
        { analysisObjectId: 'ao_1', status: 'failed', jobType: 'cellchat.infer.v1' }]} />);
    const [newest, first] = within(screen.getByRole('list', { name: 'Versions, newest first' })).getAllByRole('listitem');
    expect(newest).toHaveTextContent('Labels added: cell_type');
    expect(within(newest).queryByRole('button', { name: 'Open' })).toBeNull();
    expect(first).toHaveTextContent('Saved with no changes');
    expect(newest).toHaveTextContent('open now');
    fireEvent.click(within(first).getByRole('button', { name: 'Open' }));
    expect(onOpen).toHaveBeenCalledWith('ao_1');
    fireEvent.click(within(first).getByRole('button', { name: 'Branch' }));
    expect(onFork).toHaveBeenCalledWith(checkpoint);
  });

  it('keeps later versions in view when an earlier one is open, and says where a second line began', () => {
    const all = [version('ao_3', 'ao_1', {}), version('ao_2', 'ao_1', {}), version('ao_1', null, {})];
    render(<VersionList versions={all} selectedId="ao_1" onOpen={vi.fn()} />);
    const items = screen.getAllByRole('listitem');
    expect(within(items[0]).getByRole('button', { name: 'Open' })).toBeVisible();
    expect(items[0]).toHaveTextContent('continues from the version of');
    expect(items[1]).not.toHaveTextContent('continues from');
    expect(items[2]).toHaveTextContent('open now');
  });

  it('keeps a long history short until asked', () => {
    const versions = Array.from({ length: 11 }, (_, i) => version(`ao_${i}`, null, {}));
    render(<VersionList versions={versions} onOpen={vi.fn()} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(8);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 11 versions' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(11);
  });
});
