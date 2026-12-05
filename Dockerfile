# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS builder
WORKDIR /src
COPY apps/backend/go.mod apps/backend/go.sum ./
RUN go mod download

COPY apps/backend/ ./
ARG TARGETOS
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -o /streammate .

FROM alpine:3 AS runtime
RUN apk add --no-cache ca-certificates
WORKDIR /app
COPY --from=builder /streammate /usr/local/bin/streammate

VOLUME ["/data"]
EXPOSE 3001
ENV NODE_ENV=production PORT=3001

CMD ["streammate"]
