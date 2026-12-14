'use client';
import { useEffect, useState } from 'react';
import type { ReadPilot } from 'readpilot';
import type { QuerySnapshot } from 'firebase/firestore';

// Pass an engine owned by the authenticated provider. Key the provider
// by session epoch so React discards state when accounts switch.
export function useItems(pilot: ReadPilot) {
  const [state, setState] = useState<{ snapshot?: QuerySnapshot; error?: unknown }>({});
  useEffect(
    () =>
      pilot.watch<QuerySnapshot>(
        'list',
        (snapshot) => setState({ snapshot }),
        (error) => setState({ error }),
      ),
    [pilot],
  );
  return state;
}
