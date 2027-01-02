# Built from the root of the repo: docker build -f images/controller/Dockerfile .
FROM golang:1.27.5@sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY api api
COPY cmd cmd
COPY internal internal
RUN CGO_ENABLED=0 go build -trimpath -ldflags=-s -o /controller ./cmd

FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5
COPY --from=build /controller /controller
LABEL org.opencontainers.image.source=https://github.com/novibe-org/agentbox
USER 65532:65532
ENTRYPOINT ["/controller"]
