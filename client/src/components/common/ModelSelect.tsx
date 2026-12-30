import React from 'react';
import { SESSION_CLI_INFO } from '../../lib/sessions/sessionCli';
import type { SessionCli } from '../../types';

/** A model picker for one CLI (null while it is not known yet); the empty value means the fallback named by `empty`. */
export default function ModelSelect({ cli, value, models, empty, onChange, ...rest }: {
  cli: SessionCli | null; value: string; models: string[]; empty: string; onChange: (model: string) => void;
} & Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange'>) {
  const auto = !!cli && SESSION_CLI_INFO[cli].autoModel && !models.includes('auto');
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} {...rest}>
      <option value="">{empty}</option>
      {auto && <option value="auto">auto ({SESSION_CLI_INFO[cli].name} picks)</option>}
      {value && !(auto && value === 'auto') && !models.includes(value) && <option value={value}>{value}</option>}
      {models.map((model) => <option key={model} value={model}>{model}</option>)}
    </select>
  );
}
