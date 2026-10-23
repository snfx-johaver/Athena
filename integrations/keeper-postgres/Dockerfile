ARG POSTGRES_IMAGE=postgres:17-bookworm
FROM ${POSTGRES_IMAGE} AS extensions

ARG AGE_COMMIT=b7143d72f60db63d2d92081c5571a85df2ae8031
ARG VECTOR_COMMIT=778dacf20c07caf904557a88705142631818d8cb

SHELL ["/bin/bash", "-o", "pipefail", "-c"]
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      build-essential postgresql-server-dev-17 flex bison \
      libreadline-dev zlib1g-dev ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /build
RUN curl --fail --silent --show-error --location --retry 3 \
      "https://github.com/apache/age/archive/${AGE_COMMIT}.tar.gz" \
      | tar -xz \
    && make -C "age-${AGE_COMMIT}" PG_CONFIG=/usr/lib/postgresql/17/bin/pg_config with_llvm=no \
    && make -C "age-${AGE_COMMIT}" PG_CONFIG=/usr/lib/postgresql/17/bin/pg_config with_llvm=no install \
    && curl --fail --silent --show-error --location --retry 3 \
      "https://github.com/pgvector/pgvector/archive/${VECTOR_COMMIT}.tar.gz" \
      | tar -xz \
    && make -C "pgvector-${VECTOR_COMMIT}" PG_CONFIG=/usr/lib/postgresql/17/bin/pg_config with_llvm=no \
    && make -C "pgvector-${VECTOR_COMMIT}" PG_CONFIG=/usr/lib/postgresql/17/bin/pg_config with_llvm=no install

FROM ${POSTGRES_IMAGE}
COPY --from=extensions /usr/lib/postgresql/17/lib/age.so /usr/lib/postgresql/17/lib/vector.so /usr/lib/postgresql/17/lib/
COPY --from=extensions /usr/share/postgresql/17/extension/age* /usr/share/postgresql/17/extension/
COPY --from=extensions /usr/share/postgresql/17/extension/vector* /usr/share/postgresql/17/extension/
USER postgres
