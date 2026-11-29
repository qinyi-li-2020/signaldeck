# syntax=docker/dockerfile:1

FROM golang:1.23-alpine AS builder

WORKDIR /src

RUN apk add --no-cache git ca-certificates

COPY go.mod ./
COPY . .

RUN go mod tidy && \
    CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/auth-server ./cmd/server

# Distroless static nonroot image: zero shell, zero package manager, UID 65532
FROM gcr.io/distroless/static-debian12:nonroot

WORKDIR /app
COPY --from=builder /out/auth-server /app/auth-server

EXPOSE 8082

USER nonroot:nonroot
ENTRYPOINT ["/app/auth-server"]
