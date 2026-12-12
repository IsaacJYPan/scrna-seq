import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import ChangedSinceRun from './ChangedSinceRun';

const version = (id, parentObjId, changes) => ({
  id, parentObjId, metadata: { source: 'checkpoint.save.v1', summary: changes ? { changes } : {} },
});
const versions = [
  version('ao_1', null, {}),
  version('ao_2', 'ao_1', { labelsAdded: ['cell_type'] }),
  version('ao_3', 'ao_2', { clusters: { from: 9, to: 12 } }),
];

describe('what changed since a result was made', () => {
  it('lists the changes, and warns only when the groups themselves changed', () => {
    const view = render(<ChangedSinceRun versions={versions} resultVersionId="ao_1" currentVersionId="ao_2" />);
    expect(screen.getByRole('note')).toHaveTextContent('Changed since this was run: Labels added: cell_type.');
    expect(screen.getByRole('note')).not.toHaveTextContent('Run it again');
    view.rerender(<ChangedSinceRun versions={versions} resultVersionId="ao_1" currentVersionId="ao_3" />);
    expect(screen.getByRole('note')).toHaveTextContent('Clusters: 9 → 12');
    expect(screen.getByRole('note')).toHaveTextContent('Run it again');
  });

  it('says nothing for a result of the open version', () => {
    const { container } = render(<ChangedSinceRun versions={versions} resultVersionId="ao_3" currentVersionId="ao_3" />);
    expect(container).toBeEmptyDOMElement();
  });
});
