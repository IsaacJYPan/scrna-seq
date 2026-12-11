import { formatDateTime } from '../dates';

export const savedReferenceId = reference => reference?.kind === 'workflow-snapshot'
  ? reference.snapshotId : reference?.kind === 'analysis-object' ? reference.checkpointVersionId : reference?.versionId;

export const savedReferenceTitle = reference => reference?.kind === 'workflow-snapshot'
  ? 'Saved workflow snapshot' : reference?.kind === 'analysis-object' ? 'Saved dataset version' : 'Saved file or result';

const KIND_LABELS = {
  checkpoint: 'Saved dataset version', result_checkpoint: 'Saved dataset version', seurat: 'Analyzed dataset', matrix: 'Uploaded data',
  generic: 'Result files', table: 'Table', figure: 'Figure', file: 'Uploaded file', deg_markers: 'Marker genes',
  condition_de_results: 'Condition comparison', enrichment_results: 'Pathway enrichment', cellchat_results: 'Cell communication',
  expert_r_bundle: 'All files from an R run', expert_r_environment: 'R packages used by an R run',
};
export const savedKindLabel = type => KIND_LABELS[type] || String(type || 'Saved result').replace(/[_.-]+/g, ' ').replace(/^./, char => char.toUpperCase());

// A saved dataset version is recognised by its dataset's name, not by the name
// of the file it is stored in.
export const savedMaterialTitle = ({ label, type, datasetName }) =>
  ['checkpoint', 'result_checkpoint'].includes(type) && datasetName ? datasetName : label;
export const savedMaterialDetail = ({ type, datasetName, createdAt, ...item }) => [savedKindLabel(type),
  datasetName && savedMaterialTitle({ ...item, type, datasetName }) !== datasetName ? `from ${datasetName}` : null,
  createdAt ? `saved ${formatDateTime(createdAt)}` : null].filter(Boolean).join(' · ');
