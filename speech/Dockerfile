# syntax=docker/dockerfile:1
# Self-hosted whisper.cpp speech service (CPU only).
#
# WHISPER_MODEL selects the checksum-verified ggml model baked into the image.
# Supported values: large-v3-turbo-q8_0 (default), large-v3, large-v3-turbo,
# large-v3-q5_0, large-v3-turbo-q5_0, base, base-q5_1. Large models need
# substantially more RAM and CPU; see docs/SPEECH_RECOGNITION.md.
#
# Pinned release and checksums: the source tarball and the model are both
# verified before use, and the model is baked into the image so the runtime
# never downloads anything. Not exposed publicly in docker-compose.yml: only
# the `app` service on the same private network can reach port 8080.

# --- Build whisper.cpp -------------------------------------------------------
FROM debian:bookworm-slim AS builder

ARG WHISPER_VERSION=v1.9.5
ARG WHISPER_SHA256=ff1a9053feb509ff9d7729703355541ae9690073a6b1c40eb692c962e0dc1720
# ON compiles for the build host's CPU (AVX2/AVX512/F16C where available).
# Keep OFF for images moved between heterogeneous hosts.
ARG WHISPER_NATIVE=OFF

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        build-essential \
        ca-certificates \
        cmake \
        curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /build
RUN curl -fsSL -o whisper.tar.gz \
        "https://github.com/ggml-org/whisper.cpp/archive/refs/tags/${WHISPER_VERSION}.tar.gz" \
    && echo "${WHISPER_SHA256}  whisper.tar.gz" | sha256sum -c - \
    && tar -xzf whisper.tar.gz \
    && rm whisper.tar.gz

WORKDIR /build/whisper.cpp-1.9.5
RUN cmake -B build \
        -DCMAKE_BUILD_TYPE=Release \
        -DBUILD_SHARED_LIBS=OFF \
        -DGGML_NATIVE=${WHISPER_NATIVE} \
        -DWHISPER_BUILD_TESTS=OFF \
        -DWHISPER_BUILD_EXAMPLES=ON \
        -DWHISPER_BUILD_SERVER=ON \
    && cmake --build build --target whisper-server --parallel "$(nproc)"

# --- Verified model ----------------------------------------------------------
FROM debian:bookworm-slim AS model

# Select the model at build time, for example:
#   docker compose --profile speech build --build-arg WHISPER_MODEL=large-v3-turbo speech
# Keep WHISPER_MODEL_NAME in the app environment in sync with this value.
ARG WHISPER_MODEL=large-v3-turbo-q8_0

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl; \
    rm -rf /var/lib/apt/lists/*; \
    mkdir -p /models; \
    case "${WHISPER_MODEL}" in \
        large-v3) \
            MODEL_FILE="ggml-large-v3.bin"; \
            MODEL_SHA256="64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2" \
            ;; \
        large-v3-turbo) \
            MODEL_FILE="ggml-large-v3-turbo.bin"; \
            MODEL_SHA256="1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69" \
            ;; \
        large-v3-q5_0) \
            MODEL_FILE="ggml-large-v3-q5_0.bin"; \
            MODEL_SHA256="d75795ecff3f83b5faa89d1900604ad8c780abd5739fae406de19f23ecd98ad1" \
            ;; \
        large-v3-turbo-q5_0) \
            MODEL_FILE="ggml-large-v3-turbo-q5_0.bin"; \
            MODEL_SHA256="394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2" \
            ;; \
        large-v3-turbo-q8_0) \
            MODEL_FILE="ggml-large-v3-turbo-q8_0.bin"; \
            MODEL_SHA256="317eb69c11673c9de1e1f0d459b253999804ec71ac4c23c17ecf5fbe24e259a1" \
            ;; \
        base) \
            MODEL_FILE="ggml-base.bin"; \
            MODEL_SHA256="60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe" \
            ;; \
        base-q5_1) \
            MODEL_FILE="ggml-base-q5_1.bin"; \
            MODEL_SHA256="422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898" \
            ;; \
        *) \
            echo "Unsupported WHISPER_MODEL: ${WHISPER_MODEL}" >&2; \
            echo "Use large-v3-turbo-q8_0, large-v3, large-v3-turbo, large-v3-q5_0, large-v3-turbo-q5_0, base, or base-q5_1." >&2; \
            exit 1 \
            ;; \
    esac; \
    curl -fsSL --retry 3 -o /models/ggml-model.bin \
        "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${MODEL_FILE}"; \
    echo "${MODEL_SHA256}  /models/ggml-model.bin" | sha256sum -c -

# Pinned Silero VAD model (request-controlled; the server is not started with
# --vad so requests that need VAD opt in). Kept in the private speech image.
ARG WHISPER_VAD_SHA256=2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987
RUN set -eux; \
    curl -fsSL --retry 3 -o /models/ggml-silero-v6.2.0.bin \
        "https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin"; \
    echo "${WHISPER_VAD_SHA256}  /models/ggml-silero-v6.2.0.bin" | sha256sum -c -

# --- Runtime -----------------------------------------------------------------
FROM debian:bookworm-slim AS runtime

ENV PYTHONUNBUFFERED=1 \
    WHISPER_THREADS=8 \
    WHISPER_PORT=8080

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl libgomp1 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 speech \
    && useradd --system --uid 10001 --gid speech --home-dir /app --no-create-home speech

COPY --from=builder /build/whisper.cpp-1.9.5/build/bin/whisper-server /usr/local/bin/whisper-server
COPY --from=model --chown=speech:speech /models/ggml-model.bin /models/ggml-model.bin
COPY --from=model --chown=speech:speech /models/ggml-silero-v6.2.0.bin /models/ggml-silero-v6.2.0.bin

USER speech
EXPOSE 8080

HEALTHCHECK --interval=20s --timeout=5s --start-period=20s --retries=6 \
    CMD curl -fsS "http://127.0.0.1:${WHISPER_PORT}/health" >/dev/null || exit 1

# CPU only; the selected model path is fixed and baked into the image.
ENTRYPOINT ["sh", "-c", "exec whisper-server -m /models/ggml-model.bin --host 0.0.0.0 --port \"${WHISPER_PORT}\" -t \"${WHISPER_THREADS}\" -vm /models/ggml-silero-v6.2.0.bin --no-gpu"]
