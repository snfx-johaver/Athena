#!/bin/sh
set -eu

case "${1:-}" in
    27b)
        model="${FROST_27B_MODEL:?27B GGUF is required}"
        case "${FROST_27B_CACHE_TYPE_V:-q8_0}" in
            f16|q8_0) ;;
            *) echo "FROST_27B_CACHE_TYPE_V must be f16 or q8_0" >&2; exit 1 ;;
        esac
        set -- --port 8081 --alias qwen3.8-27b -np 2 --kv-unified \
            -c 65536 -fa on --metrics --cache-type-k f16 \
            --cache-type-v "${FROST_27B_CACHE_TYPE_V:-q8_0}" -lv 4
        case "${FROST_27B_UBATCH_SIZE:-256}" in
            256|128) set -- "$@" -ub "${FROST_27B_UBATCH_SIZE:-256}" ;;
            *) echo "FROST_27B_UBATCH_SIZE must be 256 or 128" >&2; exit 1 ;;
        esac
        ;;
    voice)
        voice_model="${FROST_VOICE_MODEL_ID:-qwen3-4b-instruct-2507}"
        case "$voice_model" in
            qwen3-4b-instruct-2507)
                model="${FROST_4B_MODEL:?4B Instruct-2507 GGUF is required}"
                ;;
            qwen3-8b)
                model="${FROST_8B_MODEL:?8B fallback GGUF is required}"
                ;;
            *) echo "Unsupported FROST_VOICE_MODEL_ID" >&2; exit 1 ;;
        esac
        set -- --port 8082 --alias "$voice_model" \
            -np 2 --no-kv-unified -c 8192 -fa on -lv 4 \
            --chat-template-kwargs '{"enable_thinking":false}'
        ;;
    embed)
        model="${FROST_EMBED_MODEL:?Embedding GGUF is required}"
        set -- --port 8083 --alias nomic-embed --embedding --pooling mean \
            -np 1 -c 2048 -b 2048 -ub 2048 -fa on
        ;;
    *) echo "Expected 27b, voice or embed" >&2; exit 1 ;;
esac

case "$model" in
    /models/*) ;;
    *) echo "GGUF must be mounted under /models" >&2; exit 1 ;;
esac
if [ ! -r "$model" ] || [ ! -s "$model" ]; then
    echo "Required GGUF is missing, empty or unreadable" >&2
    exit 1
fi
exec llama-server --host 0.0.0.0 --model "$model" -ngl all --fit off "$@"
