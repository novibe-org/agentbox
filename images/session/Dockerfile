# Built from the root of the repo: docker build -f images/session/Dockerfile .
FROM golang:1.27.5@sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY api api
COPY cmd cmd
COPY internal internal
RUN CGO_ENABLED=0 go build -trimpath -ldflags=-s -o /agentbox-session ./cmd/session

FROM docker:29.9.2-dind@sha256:9e79b879b177fbd72c34376a3dd3d91747da5db49e1f560f76aea59561471977
RUN apk add --no-cache git github-cli nodejs npm \
 && npm install -g --no-fund --no-audit @devcontainers/cli@0.89.0 \
 && npm cache clean --force
COPY --from=build /agentbox-session /usr/local/bin/agentbox-session
LABEL org.opencontainers.image.source=https://github.com/novibe-org/agentbox
