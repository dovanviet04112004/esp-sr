# MinIO and mc built from their sources at pinned release tags, unmodified (AGPLv3): MinIO no longer hands out
# images, and Bitnami's last one is older than the server that wrote the data (KEHOACH 10.2).
FROM golang:1.24-bookworm AS build
ARG MINIO_TAG=RELEASE.2025-10-15T17-29-55Z
ARG MC_TAG=RELEASE.2025-08-13T08-35-41Z
ENV CGO_ENABLED=0 MINIO_RELEASE=RELEASE MC_RELEASE=RELEASE
RUN git clone --quiet --depth 1 --branch "$MINIO_TAG" https://github.com/minio/minio /src/minio \
 && git clone --quiet --depth 1 --branch "$MC_TAG" https://github.com/minio/mc /src/mc
WORKDIR /src/minio
RUN go build -tags kqueue -trimpath -ldflags "$(go run buildscripts/gen-ldflags.go)" -o /out/minio .
WORKDIR /src/mc
RUN go build -trimpath -ldflags "$(go run buildscripts/gen-ldflags.go)" -o /out/mc .

FROM debian:bookworm-slim
COPY --from=build /out/minio /out/mc /usr/bin/
COPY --from=build /src/minio/LICENSE /usr/share/doc/minio/LICENSE
COPY --from=build /src/mc/LICENSE /usr/share/doc/mc/LICENSE
EXPOSE 9000 9001
ENTRYPOINT ["minio"]
CMD ["server", "/data"]
