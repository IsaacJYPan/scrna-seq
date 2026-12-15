'use strict';

// A fake Slurm for tests: sbatch/sacct/squeue/scancel/sinfo shell scripts on
// PATH. sbatch "runs" the job immediately by writing the runner's outputs
// (a checkpoint and result.json with its real SHA-256). Behavior is selected
// with FAKE_SLURM_MODE: complete (default), fail, hold (stays RUNNING), badsum.
// Underscore-prefixed so Vitest does not treat it as a test file.

const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPTS = {
  sbatch: `#!/bin/bash
set -e
script="\${@: -1}"; run_dir="$(dirname "$script")"
n=$(( $(cat "$FAKE_SLURM_STATE/counter" 2>/dev/null || echo 1000) + 1 )); echo "$n" > "$FAKE_SLURM_STATE/counter"
echo "$@" >> "$FAKE_SLURM_STATE/sbatch.log"
name=$(grep -m1 -- '--job-name=' "$script" | sed 's/.*--job-name=//'); echo "$name $n" >> "$FAKE_SLURM_STATE/names"
mode="\${FAKE_SLURM_MODE:-complete}"
if [ "$mode" = exec ]; then
  # Runs the job script for real; a hold.R job just stays RUNNING.
  if grep -q 'hold.R' "$script"; then echo RUNNING > "$FAKE_SLURM_STATE/$n"
  else
    set +e; bash "$script" > "$run_dir/slurm.out" 2>&1; code=$?; set -e
    if [ "$code" = 0 ]; then echo COMPLETED; elif [ "$code" = 137 ]; then echo OUT_OF_MEMORY; else echo FAILED; fi > "$FAKE_SLURM_STATE/$n"
  fi
elif [ "$mode" = fail ]; then echo "Error in Read10X_h5: boom" > "$run_dir/slurm.out"; echo FAILED > "$FAKE_SLURM_STATE/$n"
elif [ "$mode" = hold ]; then echo RUNNING > "$FAKE_SLURM_STATE/$n"
elif grep -q 'hpc-markers.R' "$script"; then
  printf 'p_val,avg_log2FC,pct.1,pct.2,p_val_adj,cluster,gene\n1e-10,2.5,0.9,0.1,1e-8,0,CD3D\n' > "$run_dir/output/markers.csv"
  sum=$(sha256sum "$run_dir/output/markers.csv" | cut -d' ' -f1)
  [ "$mode" = badsum ] && sum=0000000000000000000000000000000000000000000000000000000000000000
  size=$(stat -c %s "$run_dir/output/markers.csv")
  cat > "$run_dir/output/result.json" <<JSON
{"ok":true,"summary":{"group_by":"seurat_clusters","assay":"RNA","test_use":"wilcox","n_groups":1,"groups":["0"],"n_markers_total":1,"markers_per_group":[{"group":"0","n":1}],"top_markers":[{"group":"0","gene":"CD3D","avg_log2FC":2.5,"pct_1":0.9,"pct_2":0.1,"p_val_adj":1e-8,"rank":1}]},"result":{"saved":true,"checksum_sha256":"$sum","size_bytes":$size,"n_rows":1},"versions":{"seurat_version":"5.1.0","r_version":"4.4.1"}}
JSON
  echo COMPLETED > "$FAKE_SLURM_STATE/$n"
elif grep -q 'hpc-condition.R' "$script"; then
  if [ "$mode" = absent ]; then
    echo '{"ok":false,"code":"CONDITION_METADATA_ABSENT"}' > "$run_dir/output/result.json"
  else
    printf 'cell_type,gene,log_fc,p_value,fdr\n1,CXCL1,-1.9,0.00001,0.003\n' > "$run_dir/output/condition.csv"
    sum=$(sha256sum "$run_dir/output/condition.csv" | cut -d' ' -f1)
    size=$(stat -c %s "$run_dir/output/condition.csv")
    cat > "$run_dir/output/result.json" <<JSON
{"ok":true,"summary":{"method":"edgeR quasi-likelihood pseudobulk","cell_type_column":"seurat_clusters","top_results":[]},"result":{"saved":true,"checksum_sha256":"$sum","size_bytes":$size,"n_rows":1}}
JSON
  fi
  echo COMPLETED > "$FAKE_SLURM_STATE/$n"
elif grep -q 'hpc-cellchat.R' "$script"; then
  if [ "$mode" = absent ]; then
    echo '{"ok":false,"code":"CELLCHAT_MIN_GROUP_CELLS"}' > "$run_dir/output/result.json"
  else
    printf 'source,target,interaction,pathway,probability,p_value\nGroup 1,Group 2,MIF_CD74_CXCR4,MIF,0.12,0.001\n' > "$run_dir/output/cellchat.csv"
    sum=$(sha256sum "$run_dir/output/cellchat.csv" | cut -d' ' -f1)
    size=$(stat -c %s "$run_dir/output/cellchat.csv")
    cat > "$run_dir/output/result.json" <<JSON
{"ok":true,"summary":{"method":"CellChat","analysis_intent":"single_context","group_by":"seurat_clusters","assay":"RNA","species":"human","database_category":"secreted_signaling","p_value_cutoff":0.05,"input_cell_count":120,"analyzed_cell_count":120,"input_group_count":2,"analyzed_group_count":2,"excluded_group_count":0,"candidate_interaction_count":4,"retained_interaction_count":1,"retained_pathway_count":1,"groups":[{"group":"Group 1","input_cells":60,"analyzed_cells":60},{"group":"Group 2","input_cells":60,"analyzed_cells":60}],"excluded_groups":[],"package_versions":{"r":"4.4.1","seurat":"5.1.0","cellchat":"2.1.2","cellchat_db":"human"},"top_interactions":[{"source":"Group 1","target":"Group 2","interaction":"MIF_CD74_CXCR4","pathway":"MIF","probability":0.12,"p_value":0.001,"category":"secreted_signaling"}],"top_pathways":[{"source":"Group 1","target":"Group 2","pathway":"MIF","probability":0.12,"p_value":0.001}],"warnings":[]},"result":{"saved":true,"checksum_sha256":"$sum","size_bytes":$size,"n_rows":1}}
JSON
  fi
  echo COMPLETED > "$FAKE_SLURM_STATE/$n"
elif grep -q 'hpc-enrichment.R' "$script"; then
  printf 'pathway_id,pathway_name,normalized_enrichment_score\nGO:0006955,immune response,2.1\n' > "$run_dir/output/enrichment.csv"
  sum=$(sha256sum "$run_dir/output/enrichment.csv" | cut -d' ' -f1)
  [ "$mode" = badsum ] && sum=0000000000000000000000000000000000000000000000000000000000000000
  size=$(stat -c %s "$run_dir/output/enrichment.csv")
  cat > "$run_dir/output/result.json" <<JSON
{"ok":true,"summary":{"method":"gseGO","group_by":"seurat_clusters","assay":"RNA","species":"human","gene_set_collection":"GO_BP","rank_metric":"avg_log2FC","comparison":{"target_group":"0","reference":"rest"},"tested_pathway_count":1,"significant_pathway_count":1,"top_pathways":[{"pathway_id":"GO:0006955","pathway_name":"immune response","normalized_enrichment_score":2.1,"p_value":0.0001,"adjusted_p_value":0.01,"set_size":85,"significant":true,"direction":"positive"}]},"result":{"saved":true,"checksum_sha256":"$sum","size_bytes":$size,"n_rows":1}}
JSON
  echo COMPLETED > "$FAKE_SLURM_STATE/$n"
else
  printf 'checkpoint-bytes-%s' "$n" > "$run_dir/output/checkpoint.rds"
  sum=$(sha256sum "$run_dir/output/checkpoint.rds" | cut -d' ' -f1)
  [ "$mode" = badsum ] && sum=0000000000000000000000000000000000000000000000000000000000000000
  size=$(stat -c %s "$run_dir/output/checkpoint.rds")
  cat > "$run_dir/output/result.json" <<JSON
{"ok":true,"summary":{"n_cells":120,"n_features":2000,"n_clusters":3,"cluster_sizes":[40,40,40],"reductions":["pca","umap"],"normalization_method":"LogNormalize","resolution":0.8,"used_seed":7},"warnings":[],"effective_parameters":$(cat "$run_dir/params.json"),"checkpoint":{"saved":true,"checksum_sha256":"$sum","size_bytes":$size},"versions":{"seurat_version":"5.1.0","r_version":"4.4.1"}}
JSON
  echo COMPLETED > "$FAKE_SLURM_STATE/$n"
fi
echo "$n;cluster"
`,
  sacct: `#!/bin/bash
while [ $# -gt 0 ]; do case "$1" in -j) id="$2"; shift;; --name) name="$2"; shift;; esac; shift; done
if [ -n "$id" ]; then cat "$FAKE_SLURM_STATE/$id" 2>/dev/null; exit 0; fi
if [ -n "$name" ]; then grep "^$name " "$FAKE_SLURM_STATE/names" 2>/dev/null | awk '{print $2}'; fi
`,
  squeue: `#!/bin/bash
while [ $# -gt 0 ]; do case "$1" in -j) id="$2"; shift;; -n) name="$2"; shift;; esac; shift; done
active() { s=$(cat "$FAKE_SLURM_STATE/$1" 2>/dev/null); [ "$s" = RUNNING ] || [ "$s" = PENDING ]; }
if [ -n "$id" ]; then active "$id" && cat "$FAKE_SLURM_STATE/$id"; exit 0; fi
if [ -n "$name" ]; then for i in $(grep "^$name " "$FAKE_SLURM_STATE/names" 2>/dev/null | awk '{print $2}'); do active "$i" && echo "$i"; done; fi
exit 0
`,
  scancel: `#!/bin/bash
echo CANCELLED > "$FAKE_SLURM_STATE/$1"; echo "$1" >> "$FAKE_SLURM_STATE/scancel.log"
`,
  // Stand-in for the sandbox container command: "fake-sandbox env ... python3 <dir>/confine.py ... -- Rscript --vanilla <dir>/<file>.R <dir>".
  // It checks the confined command line and acts on its last two arguments.
  'fake-sandbox': `#!/bin/bash
args=("$@"); n=$#; file="\${args[n-2]}"; dir="\${args[n-1]}"; name=$(basename "$file")
case " $* " in *" python3 $dir/confine.py --write $dir/output --write $dir/tmp --write $dir/home --confine-reads --read $dir"*" -- Rscript --vanilla "*) ;; *) echo "unconfined command: $*" >&2; exit 64 ;; esac
case "$name" in
  expert-runner.R)
    if grep -q 'stop(' "$dir/input/analysis.R"; then echo "Error in eval(ei, envir): boom" >&2; exit 1; fi
    # A method script names its outputs in a "# fake-outputs:" line (tests only).
    outs=$(sed -n 's/^# fake-outputs: //p' "$dir/input/analysis.R")
    if [ -n "$outs" ]; then
      echo "Running the method"; ls "$dir/input/files" > "$dir/tmp/staged.txt"
      for n in $outs; do printf '{"staged":"%s"}' "$(cat "$dir/tmp/staged.txt" | tr '\n' ' ')" > "$dir/output/$n"; done
      exit 0
    fi
    echo "Running the agent script"
    printf 'cluster,n\n0,40\n1,80\n' > "$dir/output/clusters.csv"
    printf 'PNGDATA' > "$dir/output/umap.png" ;;
  probe.R)
    json="$FAKE_PROBE_JSON"
    [ -z "$json" ] && json='{"network_blocked":true,"submission_blocked":true,"credentials_hidden":true,"input_read_only":true,"writes_confined":true,"reads_confined":true,"cpus_visible":2}'
    printf '%s' "$json" > "$dir/output/probe.json" ;;
  memory.R) exit 137 ;;
esac
`,
  sinfo: `#!/bin/bash
echo "normal* up 4"; echo "gpu up 2"
`,
};

function makeWritable(dir) {
  let entries;
  try {
    fs.chmodSync(dir, 0o755);
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) makeWritable(path.join(dir, entry.name));
  }
}

// The fake commands are bash scripts found through a ':'-separated PATH, and
// the Slurm executor accepts only a POSIX remote root, so the fake cluster can
// only exist on POSIX hosts. Tests that need it skip elsewhere (e.g. Windows).
const FAKE_SLURM_SUPPORTED = process.platform !== 'win32';

function installFakeSlurm() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-slurm-'));
  const bin = path.join(base, 'bin');
  const state = path.join(base, 'state');
  const remote = path.join(base, 'remote');
  for (const dir of [bin, state, remote]) fs.mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(SCRIPTS)) {
    fs.writeFileSync(path.join(bin, name), body, { mode: 0o755 });
  }
  const saved = {};
  const env = {
    PATH: `${bin}:${process.env.PATH}`, FAKE_SLURM_STATE: state, SLURM_TRANSPORT: 'local',
    SLURM_REMOTE_ROOT: remote, SLURM_POLL_SECONDS: '1', SLURM_PARTITION: 'normal', SLURM_ACCOUNT: 'lab01',
  };
  for (const [key, value] of Object.entries(env)) { saved[key] = process.env[key]; process.env[key] = value; }
  return {
    base, state, remote,
    sbatchCalls: () => (fs.existsSync(path.join(state, 'sbatch.log')) ? fs.readFileSync(path.join(state, 'sbatch.log'), 'utf8').trim().split('\n').filter(Boolean) : []),
    scancels: () => (fs.existsSync(path.join(state, 'scancel.log')) ? fs.readFileSync(path.join(state, 'scancel.log'), 'utf8').trim().split('\n').filter(Boolean) : []),
    setState: (id, value) => fs.writeFileSync(path.join(state, String(id)), `${value}\n`),
    restore: () => {
      for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
      // The executor makes job inputs read-only (chmod -R a-w), as on a real
      // cluster. Without root, removing them needs the directories writable.
      makeWritable(base);
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

module.exports = { installFakeSlurm, FAKE_SLURM_SUPPORTED };
