import { branchRows, shortBranch } from '@beluga/shared/branch-label.js';
import { Select, type SelectEntry } from '../../components/Select.js';

/** "" stands for Current branch: new tasks follow the main folder's branch. */
export const CURRENT = '';

/** A Plastic project's worked-on branch: Current branch, or one fixed branch from the server's list. */
export function workedOnOptions(current: string | undefined, branches: readonly string[], value: string): SelectEntry<string>[] {
  const listed = value && !branches.includes(value) ? [value, ...branches] : branches;
  return [
    { value: CURRENT, label: 'Current branch', description: current ? `The branch the main folder is on, now ${shortBranch(current)}` : 'The branch the main folder is on', icon: 'branch' },
    { section: 'Always this branch', options: branchRows(listed) },
  ];
}

export function WorkedOnSelect({ id, current, branches, value, onChange, size }: { id?: string; current: string | undefined; branches: readonly string[]; value: string; onChange: (b: string) => void; size?: 'small' }) {
  return <Select id={id} size={size} mono label="Worked on branch" searchPlaceholder="Find a branch" value={value} onChange={onChange} options={workedOnOptions(current, branches, value)} />;
}
