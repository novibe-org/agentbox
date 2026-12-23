FROM docker:29.9.2-dind@sha256:9e79b879b177fbd72c34376a3dd3d91747da5db49e1f560f76aea59561471977
RUN apk add --no-cache git github-cli nodejs npm \
 && npm install -g --no-fund --no-audit @devcontainers/cli@0.89.0 \
 && npm cache clean --force
LABEL org.opencontainers.image.source=https://github.com/novibe-org/agentbox
