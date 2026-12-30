import { useEffect, useState } from 'react';
import { fetchCliDefaults, fetchReviewModels } from '../lib/api/api';
import type { SessionCli } from '../types';

// Kept between dialogs, so they open with the right CLI instead of switching after a moment.
let knownDefault: SessionCli | null = null;

/** Asks the server which CLI new sessions run; without an answer it is the last known one, or Copilot. */
export async function loadDefaultCli(): Promise<SessionCli> {
  try {
    knownDefault = (await fetchCliDefaults()).cli;
    return knownDefault;
  } catch {
    return knownDefault ?? 'copilot';
  }
}

/** The CLI new sessions run, or null until the server has answered once. */
export function useDefaultCli(): SessionCli | null {
  const [cli, setCli] = useState(knownDefault);
  useEffect(() => {
    let live = true;
    void loadDefaultCli().then((value) => { if (live) setCli(value); });
    return () => { live = false; };
  }, []);
  return cli;
}

const NO_MODELS: string[] = [];
const modelLists = new Map<SessionCli, Promise<string[]>>();

function loadModels(cli: SessionCli): Promise<string[]> {
  const known = modelLists.get(cli);
  if (known) return known;
  const list = fetchReviewModels(cli)
    .catch(() => NO_MODELS)
    .then((models) => {
      // Ask again next time when the CLI gave no list.
      if (!models?.length) modelLists.delete(cli);
      return models ?? NO_MODELS;
    });
  modelLists.set(cli, list);
  return list;
}

/** The models this CLI offers; empty while they load, or without a CLI. */
export function useCliModels(cli: SessionCli | null): string[] {
  const [loaded, setLoaded] = useState<{ cli: SessionCli; models: string[] } | null>(null);
  useEffect(() => {
    if (!cli) return;
    let live = true;
    void loadModels(cli).then((models) => { if (live) setLoaded({ cli, models }); });
    return () => { live = false; };
  }, [cli]);
  return loaded && loaded.cli === cli ? loaded.models : NO_MODELS;
}
