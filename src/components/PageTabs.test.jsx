import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { PageTabs, TabPanel } from './PageTabs';

function Example() {
  const [selected, setSelected] = React.useState('one');
  const tabs = [{ id: 'one', label: 'One' }, { id: 'two', label: 'Two', count: 3 }, { id: 'three', label: 'Three' }];
  return <>
    <PageTabs label="Sections" idPrefix="example" tabs={tabs} selected={selected} onSelect={setSelected} />
    {tabs.map(tab => <TabPanel key={tab.id} idPrefix="example" id={tab.id} selected={selected}><input aria-label={`${tab.label} draft`} /></TabPanel>)}
  </>;
}

it('switches panels by pointer and arrow keys while keeping hidden panels mounted', () => {
  render(<Example />);
  const draft = screen.getByLabelText('One draft');
  fireEvent.change(draft, { target: { value: 'kept' } });
  fireEvent.click(screen.getByRole('tab', { name: /Two/ }));
  expect(screen.getByRole('tab', { name: /Two/ })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'example-two-panel');
  fireEvent.keyDown(screen.getByRole('tab', { name: /Two/ }), { key: 'ArrowRight' });
  expect(screen.getByRole('tab', { name: 'Three' })).toHaveFocus();
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Three' }), { key: 'Home' });
  expect(screen.getByRole('tab', { name: 'One' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByLabelText('One draft')).toHaveValue('kept');
});
