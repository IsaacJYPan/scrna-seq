"""Attach complete motif ranks for one predeclared target module to a 10x capture."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import tempfile

import h5py
import numpy as np
import pyarrow as pa
import pyarrow.feather as feather


def read_names(path):
    names = Path(path).read_text().splitlines()
    if not names or any(not n.strip() or n.strip() != n for n in names) or len(set(names)) != len(names):
        raise ValueError("Supply distinct nonempty identifiers, one per line.")
    return names


def prepare(capture, database, targets, motifs, output):
    genes = read_names(targets)
    direct = read_names(motifs)
    if not 10 <= len(genes) <= 500:
        raise ValueError("Use a module of 10 to 500 genes.")
    with pa.memory_map(str(database), "r") as source:
        names = pa.ipc.open_file(source).schema.names
    if "motifs" not in names or len(set(names)) != len(names) or "motifs" in genes:
        raise ValueError("Expected genes_vs_motifs rankings with a motifs index.")
    universe = len(names) - 1
    if not 1000 <= universe <= 100000 or not set(genes).issubset(names):
        raise ValueError("Check species and module genes against the ranking universe.")
    table = feather.read_table(database, columns=["motifs", *genes], memory_map=True)
    ids = table["motifs"].to_pylist()
    if not 100 <= len(ids) <= 20000 or len(set(ids)) != len(ids) or not set(direct).issubset(ids):
        raise ValueError("Check direct motif IDs and provide 100 to 20000 unique motifs.")
    ranks = np.stack([table[g].to_numpy() for g in genes])
    if ranks.dtype.kind not in "iu" or ranks.min() < 0 or ranks.max() >= universe:
        raise ValueError("Supply zero-based integer gene rankings.")
    if (np.diff(np.sort(ranks, axis=0), axis=0) == 0).any():
        raise ValueError("Tied gene ranks.")
    with open(database, "rb") as handle:
        digest = hashlib.file_digest(handle, "sha256").hexdigest()
    with tempfile.TemporaryDirectory(dir=Path(output).parent) as temp:
        dest = Path(temp) / "indexed.h5"
        shutil.copyfile(capture, dest)
        with h5py.File(dest, "r+") as f:
            features = f["matrix/features"]
            symbols = features["name"].asstr()[:][features["feature_type"].asstr()[:] == "Gene Expression"]
            if not set(genes).issubset(symbols) or len(set(symbols)) != len(symbols):
                raise ValueError("Use unique measured RNA targets.")
            group = f.create_group("matrix/cairn_cistarget_v1")
            group["genes"] = np.asarray(genes, dtype="S")
            group["motifs"] = np.asarray(ids, dtype="S")
            group["direct"] = np.isin(ids, direct).astype("i4")
            group["ranks"] = ranks.astype("i4")
            group["universe"] = [universe]
            group["sha256"] = [digest.encode()]
        os.link(dest, output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("capture", "database", "targets", "motifs", "output"):
        parser.add_argument(arg)
    prepare(**vars(parser.parse_args()))
