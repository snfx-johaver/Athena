ARG POSTGRES_IMAGE=ghcr.io/immich-app/postgres:17-vectorchord0.5.3@sha256:de30761f0081f2adcdcdb3fdcfa2d53aa73badb3712f943bf84eaffc8fc706af
FROM ${POSTGRES_IMAGE} AS extensions

ARG AGE_COMMIT=b7143d72f60db63d2d92081c5571a85df2ae8031

USER root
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
    && rm -rf /var/lib/apt/lists/*

FROM ${POSTGRES_IMAGE}
COPY --from=extensions /usr/lib/postgresql/17/lib/age.so /usr/lib/postgresql/17/lib/
COPY --from=extensions /usr/share/postgresql/17/extension/age* /usr/share/postgresql/17/extension/
USER postgres
