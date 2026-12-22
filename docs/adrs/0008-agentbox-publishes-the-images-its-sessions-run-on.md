---
status: accepted
date: 2026-12-22
decision-makers: Stefan Stührmann
---

# agentbox publishes the images its sessions run on

## Context and Problem Statement

A session took about four minutes to start: its pod installed git, the GitHub CLI, Node and the Dev Container CLI, unpinned, and its own Docker built the workspace's image and Features from scratch, as no session shares another's images. Most workspaces use the same image and Features. Where does a session's software come from, so that it starts fast and from known versions?

## Decision Drivers

* A session is ready within a minute, the first on a host included
* Every session runs software of a known version, not whatever a package index serves that day
* No new credentials in sessions, and no build pipeline in each workspace repo

## Considered Options

* agentbox publishes a session image and a standard dev container with its releases
* A cache on the host for images and build layers
* Each workspace repo prebuilds its own dev container image

## Decision Outcome

Chosen option: "agentbox publishes a session image and a standard dev container with its releases", because it removes both the installs and the build from every session start, for every workspace that names the standard image, with public images that need no credentials. The session image is built with each CLI release and pinned by digest in its chart; the standard dev container is built with each Feature release and carries its version, so a workspace that names its major version gets every release within it.

It shaped the views `containers` and `startSessionOnStandardImage`.

### Consequences

* Good, because a session pulls finished images and builds nothing
* Good, because a CLI always starts the session image of its own release
* Bad, because a workspace with its own image or extra Features stays as slow as before
* Bad, because the images are only as fresh as agentbox's last release

## Pros and Cons of the Options

### A cache on the host for images and build layers

* Good, because it speeds up every workspace, whatever its image
* Bad, because the first session of each workspace on a host still builds, and Docker's registry mirror serves Docker Hub only

### Each workspace repo prebuilds its own dev container image

* Good, because the first session is fast for any image
* Bad, because every workspace repo needs its own build pipeline, and private images need a pull credential in every session
