# ---- Build stage ----
FROM golang:1.22-alpine AS build
ENV CGO_ENABLED=0 GOOS=linux GOTOOLCHAIN=local
WORKDIR /src

# Cache das dependências
COPY go.mod go.sum ./
RUN go mod download

COPY . .
RUN go build -trimpath -ldflags="-s -w" -o /out/app .

# ---- Runtime stage ----
FROM alpine:latest
RUN addgroup -S app && adduser -S -G app app && mkdir /data && chown app:app /data
COPY --from=build /out/app /usr/local/bin/app
USER app
ENV AUDIT_FILE=/data/audit.log
VOLUME /data
ENTRYPOINT ["/usr/local/bin/app"]
