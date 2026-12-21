import { useState } from 'react';
import { useApp } from './beluga.js';
import { nameToSave, ownNameOf } from './own-name.js';

/** A field for your name: shows your name until you type, and `commit` → what to save (or nothing). */
export function useOwnNameField(): { readonly value: string; readonly current: string; readonly edit: (v: string) => void; readonly commit: () => string | undefined } {
  const current = useApp(ownNameOf);
  const [draft, setDraft] = useState<string | undefined>(undefined);
  return {
    value: draft ?? current,
    current,
    edit: setDraft,
    commit: () => {
      const next = nameToSave(draft, current);
      setDraft(undefined);
      return next;
    },
  };
}
