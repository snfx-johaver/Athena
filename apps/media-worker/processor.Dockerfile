FROM python:3.12-slim-trixie AS python-deps
COPY requirements.txt /opt/media/requirements.txt
RUN apt-get update && apt-get install -y --no-install-recommends build-essential \
    && pip install --no-cache-dir --prefix=/install -r /opt/media/requirements.txt

FROM python:3.12-slim-trixie
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg tini mkvtoolnix curl ca-certificates mesa-vulkan-drivers libvulkan1 \
    && mkdir -p /opt/media \
    && cp /usr/share/vulkan/icd.d/lvp_icd*.json /opt/media/lavapipe.json \
    && rm -rf /var/lib/apt/lists/*
RUN curl --fail --location --retry 2 -o /tmp/dovi.tar.gz \
      https://github.com/quietvoid/dovi_tool/releases/download/2.3.4/dovi_tool-2.3.4-x86_64-unknown-linux-musl.tar.gz \
    && echo "1844258e13c26607b32224bf1fa82b595d3b35949f5467405fda560daad32b3f  /tmp/dovi.tar.gz" | sha256sum --check - \
    && tar -xzf /tmp/dovi.tar.gz -C /usr/local/bin ./dovi_tool \
    && rm /tmp/dovi.tar.gz
COPY --from=python-deps /install /usr/local
COPY process.py /opt/media/process.py
ENV OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=2 CT2_USE_EXPERIMENTAL_PACKED_GEMM=1 \
    VK_DRIVER_FILES=/opt/media/lavapipe.json LP_NUM_THREADS=2 MESA_SHADER_CACHE_DISABLE=true
ENTRYPOINT ["/usr/bin/tini", "--", "python", "/opt/media/process.py"]
