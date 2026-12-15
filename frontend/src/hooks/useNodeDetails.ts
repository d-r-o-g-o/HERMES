import { useEffect, useState } from 'react';
import { OWN_ACCESS, type FileSource } from '../actions';
import { apiFetch, ApiError } from '../api/client';
import type { NodeDetailsResponse } from '../types';

/** Loads an item's details; bump `revision` to reload in place. */
export function useNodeDetails(id: string | null, revision: number, source: FileSource = OWN_ACCESS) {
  const [details, setDetails] = useState<NodeDetailsResponse | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!id) return;
    let live = true;
    setError('');
    apiFetch<NodeDetailsResponse>(source.details(id))
      .then((res) => live && setDetails(res))
      .catch((err) => live && setError(err instanceof ApiError ? err.message : 'Could not load this item'));
    return () => {
      live = false;
    };
  }, [id, revision, source]);

  // Never show the previous item's details under a new selection.
  return { details: details?.node.id === id ? details : null, error };
}
