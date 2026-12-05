import { useEffect, useState } from 'react';

// The project's Slurm cluster, when this installation has one configured and
// reachable; null otherwise. Pages offer it as a "Run on" choice.
export function useSlurmTarget(projectId) {
  const [target, setTarget] = useState(null);
  useEffect(() => {
    let active = true;
    setTarget(null);
    const api = window.electronAPI || {};
    if (!projectId || typeof api.listComputeTargets !== 'function') return undefined;
    api.listComputeTargets(projectId).then((result) => {
      const slurm = (result?.targets || []).find(candidate => candidate.name === 'slurm');
      if (active && slurm?.available) setTarget(slurm);
    }).catch(() => {});
    return () => { active = false; };
  }, [projectId]);
  return target;
}
