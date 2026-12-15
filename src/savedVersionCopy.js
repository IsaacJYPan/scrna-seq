// Copies a saved version from the computer that wrote it to the server and
// waits for the copy. Resolves once the server holds it; rejects with the
// reason shown to the person otherwise.
export async function copySavedVersionToServer(api, projectId, objectId, { intervalMs = 3000, maxPolls = 2400 } = {}) {
  let placement = await api.copyAnalysisObjectToServer(projectId, objectId);
  for (let i = 0; i < maxPolls && placement?.location !== 'server' && placement?.transfer?.state === 'copying'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    placement = await api.getAnalysisObjectPlacement(projectId, objectId);
  }
  if (placement?.location !== 'server') {
    throw new Error(placement?.transfer?.error || 'The copy did not finish. Check that the runner is still running, then try again.');
  }
  return placement;
}

// Copies a saved version to the computer new analyses run on, relayed through
// the server, and waits for it. Resolves once that computer holds it.
export async function copySavedVersionToComputer(api, projectId, objectId, { intervalMs = 3000, maxPolls = 2400 } = {}) {
  let placement = await api.copyAnalysisObjectToComputer(projectId, objectId);
  const copying = () => placement?.location === 'computer' && placement?.computerTransfer?.state === 'copying';
  for (let i = 0; i < maxPolls && copying(); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    placement = await api.getAnalysisObjectPlacement(projectId, objectId);
  }
  // Already there (the holder, or a copy made before) needs no relay.
  const done = placement?.location === 'server' || !placement?.computerTransfer || placement.computerTransfer.state === 'done';
  if (!done) {
    throw new Error(placement?.computerTransfer?.error || 'The copy did not finish. Check that both computers are running, then try again.');
  }
  return placement;
}
