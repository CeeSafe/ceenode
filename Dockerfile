# Tools for building Edge.js and running Node's own test suite against it.
# Sources and builds live in the `ceenode-work` volume, not in this image.
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential clang libclang-rt-18-dev lld-20 cmake ninja-build python3 git make perl xz-utils \
      curl ca-certificates libicu-dev pkg-config procps lsof strace iproute2 tzdata locales \
 && rm -rf /var/lib/apt/lists/*
# The CeeSafe compiler, pinned by version and checksum.
ARG CEESAFEC=0.95.121
ARG CEESAFEC_SHA256=47b90ea93ea5819dcd8faff4525e7ddfcd311b19bb6e8e943e889ed5b35af000
RUN curl -fsSL -o /tmp/c.tar.gz https://github.com/CeeSafe/CeeSafe/releases/download/v$CEESAFEC/ceesafec-linux-x64.tar.gz \
 && echo "$CEESAFEC_SHA256  /tmp/c.tar.gz" | sha256sum -c - \
 && mkdir -p /opt/ceesafe && tar xzf /tmp/c.tar.gz -C /opt/ceesafe && rm /tmp/c.tar.gz \
 && ln -s "$(find /opt/ceesafe -name ceesafec -type f | head -1)" /usr/local/bin/ceesafec
# Node's tests behave differently as root, so nothing here runs as root.
RUN useradd -m -u 1001 dev && mkdir /work /results && chown dev:dev /work /results
USER dev
ENV CC=clang CXX=clang++ LANG=C.UTF-8
WORKDIR /work
