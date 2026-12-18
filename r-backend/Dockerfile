# syntax=docker/dockerfile:1.7
ARG R_BASE_IMAGE=scientific-base
FROM rocker/r-ver:4.5.3 AS scientific-base

ARG APP_UID=10001
ARG APP_GID=10001

# Install system dependencies required for Seurat, Plumber, and other R packages
RUN apt-get update -qq && apt-get install -y --no-install-recommends \
    libcurl4-openssl-dev \
    libssl-dev \
    libxml2-dev \
    libhdf5-dev \
    libsodium-dev \
    libuv1-dev \
    libfontconfig1-dev \
    libharfbuzz-dev \
    libfribidi-dev \
    libpng-dev \
    libtiff5-dev \
    libfftw3-dev \
    libgsl-dev \
    libtbb-dev \
    libjpeg-dev \
    patch \
    && rm -rf /var/lib/apt/lists/*

# RcppEigen emits thousands of harmless GCC attribute warnings on the hosted
# Linux runner. Keep useful compiler errors visible while suppressing that one
# warning class for build-time source compilation only.
RUN install -d -m 0755 /root/.R \
    && printf '%s\n' \
      'CXXFLAGS += -Wno-ignored-attributes' \
      'CXX11FLAGS += -Wno-ignored-attributes' \
      'CXX14FLAGS += -Wno-ignored-attributes' \
      'CXX17FLAGS += -Wno-ignored-attributes' \
      'CXX20FLAGS += -Wno-ignored-attributes' \
      > /root/.R/Makevars

COPY --chmod=0755 install-r-packages.sh /usr/local/bin/install-r-packages

# Install remotes to install specific package versions if needed.
RUN install-r-packages remotes \
    -e "install.packages('remotes', repos='https://cloud.r-project.org/')"

# Compile the heaviest Seurat prerequisite in its own cacheable, single-core
# layer. The installer emits one heartbeat per minute, suppresses successful
# compiler noise, and exposes a bounded diagnostic tail on failure.
RUN install-r-packages RcppEigen \
    -e "install.packages('RcppEigen', repos='https://cloud.r-project.org/')"

# Install CRAN dependencies. hdf5r is REQUIRED for Read10X_h5 (the tenx_h5 Seurat
# pipeline input): it is only a Seurat *Suggests*, so it must be installed explicitly
# or the seurat.pipeline.v1 endpoint fails. libhdf5-dev (above) provides its system lib.
# svglite is how ggsave writes the SVG view of every standard figure; it is only
# a ggplot2 Suggests, so without it each figure recipe fails at export.
RUN install-r-packages seurat-cran-dependencies \
    -e "install.packages(c('plumber', 'jsonlite', 'digest', 'Seurat', 'hdf5r', 'ggplot2', 'base64enc', 'svglite'), repos='https://cloud.r-project.org/')"

# Install Bioconductor dependencies pinned to the R 4.5-compatible release.
# Ranked pathway enrichment is a production worker operation, so its local GO
# databases and execution packages are mandatory image dependencies rather than
# optional packages fetched at request time.
# BiocParallel 1.44 (Bioconductor 3.22) does not compile against BH 1.93's Boost
# headers, so BH is pinned to 1.90 and the package install does not update it.
RUN install-r-packages bioconductor-dependencies \
    -e "if (!require('BiocManager', quietly = TRUE)) install.packages('BiocManager', repos='https://cloud.r-project.org/'); BiocManager::install(version='3.22', ask=FALSE); install.packages('https://cloud.r-project.org/src/contrib/Archive/BH/BH_1.90.0-1.tar.gz', repos=NULL, type='source'); stopifnot(as.character(packageVersion('BH')) == '1.90.0.1'); BiocManager::install(c('ComplexHeatmap', 'BiocGenerics', 'BiocNeighbors', 'clusterProfiler', 'fgsea', 'AnnotationDbi', 'org.Hs.eg.db', 'org.Mm.eg.db', 'GO.db', 'edgeR', 'limma'), ask=FALSE, update=FALSE)"

# BiocManager may update Matrix after SeuratObject was first compiled as a
# Seurat dependency. Rebuild SeuratObject against the final Matrix ABI so the
# production image does not start with a potentially incompatible native-code
# warning.
RUN install-r-packages seurat-object-abi-rebuild \
    -e "install.packages('SeuratObject', repos='https://cloud.r-project.org/'); stopifnot(requireNamespace('SeuratObject', quietly=TRUE))"

# CellChat inference is a durable worker operation. Keep its numerical backend and
# exact reviewed CellChat source revision in the default image rather than fetching
# packages at request time or relying on the old optional legacy build path.
RUN install-r-packages cellchat-nmf \
    -e "install.packages('NMF', repos='https://cloud.r-project.org/')"

# CellChat 2.1.2 imports `presto`, which is no longer available from the
# configured CRAN repository. Install the upstream R package from an immutable
# reviewed commit before CellChat so image builds never fall back to an
# unresolvable package name.
RUN install-r-packages cellchat-presto \
    -e "remotes::install_github('immunogenomics/presto@a24772a135c7895a8183b007376050556c60a05b', upgrade='never')"

RUN install-r-packages cellchat-v2.1.2 \
    -e "remotes::install_github('jinworks/CellChat@a0d3b2d231d46c8787177fffeac908270c253747', upgrade='never')"

# install.packages() reports individual source-package failures as warnings and
# can otherwise leave a successfully built but unusable image. Fail the image
# build unless every runtime dependency is actually loadable.
RUN Rscript -e "required <- c('plumber', 'jsonlite', 'digest', 'Seurat', 'hdf5r', 'ggplot2', 'base64enc', 'svglite', 'ComplexHeatmap', 'BiocGenerics', 'BiocNeighbors', 'clusterProfiler', 'fgsea', 'AnnotationDbi', 'org.Hs.eg.db', 'org.Mm.eg.db', 'GO.db', 'edgeR', 'limma', 'NMF', 'presto', 'CellChat'); missing <- required[!vapply(required, requireNamespace, logical(1), quietly=TRUE)]; if (length(missing)) stop('Missing required R packages: ', paste(missing, collapse=', ')); if (!identical(as.character(utils::packageVersion('CellChat')), '2.1.2')) stop('Unexpected CellChat version: ', as.character(utils::packageVersion('CellChat')))"

# Trusted method library (trusted-methods/catalog.json, "packages" fields).
# Off by default until each addition is image-tested; methods whose package is
# missing fail with a clear message. Build with
# --build-arg INSTALL_TRUSTED_METHOD_PACKAGES=true to include them.
ARG INSTALL_TRUSTED_METHOD_PACKAGES=false
COPY install-velocity.R /tmp/install-velocity.R
RUN if [ "$INSTALL_TRUSTED_METHOD_PACKAGES" = "true" ]; then \
      apt-get update -qq \
      && apt-get install -y --no-install-recommends libudunits2-dev libgdal-dev libgeos-dev libproj-dev libgit2-dev libgmp-dev libglpk-dev python3-venv libpython3-dev libgl1 libglib2.0-0 libfontconfig1-dev libfribidi-dev libharfbuzz-dev \
      && python3 -m venv /opt/cell2location \
      && /opt/cell2location/bin/pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cpu 'torch==2.6.0+cpu' \
      && /opt/cell2location/bin/pip install --no-cache-dir 'numpy==1.26.4' 'pyro-ppl==1.9.1' 'scvi-tools==1.3.3' 'cell2location==0.1.5' 'anndata==0.12.19' 'pandas==2.3.3' 'scanpy==1.11.5' 'lightning==2.6.6' \
      && /opt/cell2location/bin/pip check \
      && install-r-packages trusted-method-cran -e "install.packages(c('reticulate', 'future', 'parallelly', 'doFuture', 'harmony', 'lme4', 'ape', 'RANN', 'mclust', 'flexmix', 'ROCR', 'caTools', 'spatstat.explore', 'spatstat.geom', 'vegan', 'babelgene'), repos='https://cloud.r-project.org/'); install.packages('https://cloud.r-project.org/src/contrib/Archive/msigdbr/msigdbr_7.5.1.tar.gz', repos=NULL, type='source'); stopifnot(as.character(packageVersion('msigdbr')) == '7.5.1')" \
      && install-r-packages trusted-method-bioconductor -e "BiocManager::install(c('SingleCellExperiment', 'scDblFinder', 'muscat', 'MetaNeighbor', 'EBImage', 'scmap', 'SPOTlight', 'SpaNorm', 'SpatialExperiment', 'SummarizedExperiment', 'crumblr', 'variancePartition', 'WGCNA', 'miQC', 'DNAcopy', 'MAST', 'celda', 'speckle', 'miloR', 'UCell', 'tradeSeq', 'destiny', 'bluster', 'scran', 'scuttle', 'GENIE3', 'DropletUtils', 'DESeq2', 'GSVA', 'progeny', 'decoupleR', 'dorothea', 'statmod', 'AUCell', 'slingshot', 'SingleR', 'celldex', 'pcaMethods', 'batchelor', 'Banksy'), ask=FALSE, update=FALSE)" \
      && install-r-packages trusted-nichenetr -e "remotes::install_github('saeyslab/nichenetr@66f90d5eeafef280b2b2f339b3fd70ffec1781dd', upgrade='never')" \
      && install-r-packages trusted-multinichenetr -e "remotes::install_github('saeyslab/multinichenetr@f1db92cf1ef72fee6edfa570d0bd6055d943a064', upgrade='never')" \
      && RETICULATE_PYTHON=/opt/cell2location/bin/python Rscript -e "stopifnot(reticulate::py_module_available('cell2location.models'), requireNamespace('nichenetr'), requireNamespace('multinichenetr'))" \
      && install-r-packages trusted-method-rcppml -e "remotes::install_github('cran/RcppML@10d0c0f9a7706a18036186d50b21b7600b6e08a3', upgrade='never')" \
      && install-r-packages trusted-method-dsb -e "remotes::install_github('cran/dsb@c69aafaa537361762969aae8793dec9ffdaaa987', upgrade='never')" \
      && install-r-packages trusted-method-inext -e "remotes::install_github('cran/iNEXT@4a545055d54b91bfff3f70e39ad13bb826111685', upgrade='never')" \
      && install-r-packages trusted-method-mglm -e "remotes::install_github('cran/MGLM@2d3d14956f2e0beaa6f5d403b20d42723adb1254', upgrade='never')" \
      && install-r-packages trusted-method-nebula -e "remotes::install_github('cran/nebula@47b39a4421a98648a6814766f09eeb38b1c68106', upgrade='never')" \
      && install-r-packages trusted-method-doubletfinder -e "remotes::install_github('chris-mcginnis-ucsf/DoubletFinder@1b244d8f0d54b4b1cb4365639931bbb16f01e1cd', upgrade='never')" \
      && install-r-packages trusted-method-soupx -e "remotes::install_github('constantAmateur/SoupX@8d89492306a7e82a79a3c0588b806d5127f2003c', upgrade='never')" \
      && install-r-packages trusted-method-kbet -e "remotes::install_github('theislab/kBET@afc5f431bcbefd73267acc066a0f2e4eaa10a355', upgrade='never')" \
      && install-r-packages trusted-method-velocity /tmp/install-velocity.R \
      && install-r-packages trusted-method-spark -e "remotes::install_github('xzhoulab/SPARK@a8b4bf27b804604dfda53da42992f100b8e4e727', upgrade='never')" \
      && install-r-packages trusted-method-lisi -e "remotes::install_github('immunogenomics/LISI@a917556310d8d2c66833dcc35aa3d0f4d1b6e0f4', upgrade='never')" \
      && install-r-packages trusted-method-rctd -e "remotes::install_github('dmcable/spacexr@6be49015228d19aa293c92d615beabe90be56a97', upgrade='never')" \
      && Rscript -e "stopifnot(all(c('Reference','SpatialRNA','create.RCTD','run.RCTD') %in% getNamespaceExports('spacexr')), all(file.exists(file.path(system.file('extdata','Qmat',package='spacexr',mustWork=TRUE), c(sprintf('Q_mat_%d.rds',1:5),'X_vals.rds')))))" \
      && install-r-packages trusted-method-seurat-wrappers -e "remotes::install_github('satijalab/seurat-wrappers@8728711e325f6561f4bde164e37953eb8f100e58', upgrade='never')" \
      && Rscript -e "loc <- AnnotationDbi::select(org.Hs.eg.db::org.Hs.eg.db, keys='TP53', keytype='SYMBOL', columns='CHRLOC'); stopifnot(any(loc[['CHRLOCCHR']]=='17' & is.finite(loc[['CHRLOC']])))" \
      && install-r-packages trusted-method-references -e "dir.create('/opt/cairn/references', recursive=TRUE); for (name in c('HumanPrimaryCellAtlasData', 'BlueprintEncodeData', 'MonacoImmuneData', 'DatabaseImmuneCellExpressionData', 'MouseRNAseqData', 'ImmGenData')) saveRDS(getExportedValue('celldex', name)(), file.path('/opt/cairn/references', paste0(name, '.rds')))" \
      && chmod -R a+rX /opt/cairn/references \
      && Rscript -e "required <- c('cluster', 'MGLM', 'nebula', 'iNEXT', 'dsb', 'RcppML', 'kBET', 'harmony', 'lme4', 'ape', 'RANN', 'mclust', 'flexmix', 'ROCR', 'caTools', 'spatstat.explore', 'spatstat.geom', 'vegan', 'msigdbr', 'SingleCellExperiment', 'scDblFinder', 'muscat', 'MetaNeighbor', 'EBImage', 'scmap', 'SPOTlight', 'SpaNorm', 'SpatialExperiment', 'SummarizedExperiment', 'crumblr', 'variancePartition', 'WGCNA', 'miQC', 'DNAcopy', 'MAST', 'celda', 'speckle', 'miloR', 'UCell', 'tradeSeq', 'destiny', 'bluster', 'scran', 'scuttle', 'GENIE3', 'DropletUtils', 'DESeq2', 'GSVA', 'progeny', 'decoupleR', 'dorothea', 'statmod', 'AUCell', 'slingshot', 'SingleR', 'celldex', 'batchelor', 'Banksy', 'DoubletFinder', 'velocyto.R', 'SPARK', 'lisi', 'SoupX', 'spacexr', 'SeuratWrappers'); missing <- required[!vapply(required, requireNamespace, logical(1), quietly=TRUE)]; if (length(missing)) stop('Missing trusted-method packages: ', paste(missing, collapse=', '))"; \
    else \
      echo "Skipping trusted-method packages. Set INSTALL_TRUSTED_METHOD_PACKAGES=true to include them."; \
    fi

# Optional legacy/prototype dependency. SeuratDisk-backed H5AD/H5Seurat import remains
# outside the supported durable input contract, so a trusted local build must opt in.
ARG INSTALL_OPTIONAL_R_PACKAGES=false
RUN if [ "$INSTALL_OPTIONAL_R_PACKAGES" = "true" ]; then \
      install-r-packages optional-seurat-disk -e "remotes::install_github('mojaveazure/seurat-disk')"; \
    else \
      echo "Skipping optional SeuratDisk package. Set INSTALL_OPTIONAL_R_PACKAGES=true to include it."; \
    fi

# Reference Jupyter kernel support is installed at build time. Exact R package
# versions and the operating-system client packages are captured in the image
# manifest; isolated analysis containers never download dependencies.
RUN apt-get update -qq && apt-get install -y --no-install-recommends \
    libzmq3-dev python3-jupyter-client jupyter-client jupyter-core \
    && rm -rf /var/lib/apt/lists/*
RUN install-r-packages private-r-kernel \
    -e "versions <- c(uuid='1.2-2', repr='1.1.7', pbdZMQ='0.3-14', IRdisplay='1.1', IRkernel='1.3.2'); cran <- 'https://cran.r-project.org/src/contrib'; for (pkg in names(versions)) { v <- versions[[pkg]]; urls <- c(sprintf('%s/%s_%s.tar.gz', cran, pkg, v), sprintf('%s/Archive/%s/%s_%s.tar.gz', cran, pkg, pkg, v)); tarball <- tempfile(fileext='.tar.gz'); ok <- FALSE; for (url in urls) if (!ok) ok <- !inherits(try(utils::download.file(url, tarball, mode='wb', quiet=TRUE), silent=TRUE), 'try-error'); if (!ok) stop('Pinned package source unavailable: ', pkg, ' ', v); utils::install.packages(tarball, repos=NULL, type='source') }; stopifnot(all(vapply(names(versions), function(pkg) utils::packageVersion(pkg) == package_version(versions[[pkg]]), logical(1)))); IRkernel::installspec(user=FALSE)"
RUN --network=none /usr/bin/python3 -c "from jupyter_client import KernelManager; from jupyter_client.kernelspec import KernelSpecManager; assert 'IRkernel::main' in ' '.join(KernelSpecManager().get_kernel_spec('ir').argv)"

COPY image-packages.R /tmp/image-packages.R
RUN --network=none Rscript /tmp/image-packages.R manifest private \
    && rm -f /tmp/image-packages.R /usr/local/bin/install-r-packages /root/.R/Makevars

# A registry digest supplied by build-r-images.py skips the scientific build
# entirely. The default keeps existing local/private Compose builds functional.
FROM ${R_BASE_IMAGE} AS runtime
ARG APP_UID=10001
ARG APP_GID=10001

# Copy only the runtime files admitted by r-backend/.dockerignore. Application
# code remains root-owned; the unprivileged runtime may write only to the
# explicitly created storage roots (which are replaced by persistent volumes in
# the supported deployment topology).
WORKDIR /app
COPY plumber.R run.R expert-runner.R private-kernel-bridge.py private-kernel-init.R generate-demo-template.R sample_data.csv /app/
COPY lib/ /app/lib/

RUN rm -f /usr/local/bin/install-r-packages /root/.R/Makevars /app/install-r-packages.sh \
    && groupadd --gid "${APP_GID}" appuser \
    && useradd --uid "${APP_UID}" --gid "${APP_GID}" --create-home \
      --shell /usr/sbin/nologin appuser \
    && install -d -o "${APP_UID}" -g "${APP_GID}" -m 0750 \
      /app/storage-volume /app/storage-volume/data \
      /app/vault-volume /app/vault-volume/vault \
    && install -d -o "${APP_UID}" -g "${APP_GID}" -m 0755 \
      /work /work/input /work/output

ENV HOME=/home/appuser \
    CAIRN_R_PACKAGE_MANIFEST=/usr/local/share/cairn/r-packages.json
USER appuser

# Expose the Plumber port
EXPOSE 8000

# Run the Plumber API
ENTRYPOINT ["Rscript", "run.R"]
