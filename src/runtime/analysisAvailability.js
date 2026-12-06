// Plain-language explanation for an analysis whose R packages are missing,
// depending on where the person's analyses run: the server, or their own
// connected computer (a runner), where they can install the packages themselves.

const NAMES = {
  pathwayEnrichment: { label: 'Pathway enrichment', packages: 'The R packages it needs (clusterProfiler, fgsea and the gene annotations)' },
  cellChat: { label: 'Cell communication', packages: 'The CellChat R package it needs' },
};

export function missingAnalysisHelp(computeStatus, analysis) {
  const { label, packages } = NAMES[analysis];
  if (computeStatus?.where === 'runner') {
    const computer = computeStatus.runnerName ? `your computer "${computeStatus.runnerName}"` : 'your connected computer';
    return {
      title: `${label} is not set up on ${computer} yet.`,
      detail: `${packages} ${analysis === 'cellChat' ? 'is' : 'are'} not installed there. In the Cairn app on that computer, click Install; or run node runner/cairn-runner.cjs install-r-packages. Installing takes 10 to 30 minutes, and the page updates when it finishes.`,
    };
  }
  return {
    title: `${label} is not available on this analysis server.`,
    detail: `${packages} ${analysis === 'cellChat' ? 'is' : 'are'} not installed. If you run the app yourself, install ${analysis === 'cellChat' ? 'it' : 'them'} with the command below (10 to 30 minutes), then restart the app. Otherwise ask whoever runs the server.`,
    command: 'npm run local:setup -- --install-r-packages',
  };
}
