FROM nvidia/cuda:12.8.1-devel-ubuntu24.04 AS build

ARG LLAMA_CPP_REVISION=0da2b846c5ab3a009f8ee022e065c95a3c4f4ac4
ARG CUDA_ARCHITECTURES=120
ARG BUILD_JOBS=2
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates git cmake ninja-build g++ libssl-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git init && git remote add origin https://github.com/ggml-org/llama.cpp.git \
    && git fetch --depth 1 origin "${LLAMA_CPP_REVISION}" \
    && git checkout --detach FETCH_HEAD \
    && test "$(git rev-parse HEAD)" = "${LLAMA_CPP_REVISION}"
RUN cmake -S . -B build -G Ninja \
    -DCMAKE_BUILD_TYPE=Release -DGGML_CUDA=ON \
    -DCMAKE_CUDA_ARCHITECTURES="${CUDA_ARCHITECTURES}" \
    -DGGML_NATIVE=OFF -DBUILD_SHARED_LIBS=OFF \
    -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF \
    -DLLAMA_BUILD_TOOLS=ON -DLLAMA_BUILD_APP=OFF -DLLAMA_BUILD_SERVER=ON \
    -DLLAMA_BUILD_UI=OFF -DLLAMA_USE_PREBUILT_UI=OFF \
    && cmake --build build --target llama-server -j "${BUILD_JOBS}"

FROM nvidia/cuda:12.8.1-runtime-ubuntu24.04
ARG LLAMA_CPP_REVISION=0da2b846c5ab3a009f8ee022e065c95a3c4f4ac4
LABEL org.opencontainers.image.title="Frost model runtime" \
      org.opencontainers.image.source="https://github.com/snfx-johaver/Athena" \
      org.athena.llama-cpp.revision="${LLAMA_CPP_REVISION}"
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates libgomp1 libssl3t64 python3 supervisor \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/build/bin/llama-server /usr/local/bin/llama-server
COPY --from=build /src/LICENSE /usr/share/doc/llama.cpp/LICENSE
COPY start-model.sh /usr/local/bin/start-model
COPY supervisord.conf /etc/frost/supervisord.conf
COPY smoke.py /opt/frost/smoke.py
RUN chmod 755 /usr/local/bin/start-model
ENV FROST_27B_MODEL=/models/qwen3.8-27b-q4_k_m.gguf \
    FROST_VOICE_MODEL_ID=qwen3-4b-instruct-2507 \
    FROST_4B_MODEL=/models/qwen3-4b-instruct-2507-q4_k_m.gguf \
    FROST_8B_MODEL=/models/qwen3-8b-q4_k_m.gguf \
    FROST_EMBED_MODEL=/models/nomic-embed.gguf \
    FROST_27B_CACHE_TYPE_V=q8_0 \
    FROST_27B_UBATCH_SIZE=256 \
    FROST_27B_AUTORESTART=true \
    FROST_27B_START_RETRIES=3
EXPOSE 8081 8082 8083
HEALTHCHECK --interval=15s --timeout=10s --start-period=300s --retries=4 \
    CMD ["python3", "/opt/frost/smoke.py", "--health-only"]
STOPSIGNAL SIGTERM
CMD ["supervisord", "-n", "-c", "/etc/frost/supervisord.conf"]
