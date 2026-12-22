---
status: accepted
date: 2026-12-22
decision-makers: Stefan Stührmann
---

# Credentials reach a host as Kubernetes Secrets

## Context and Problem Statement

A host needs its owner's credentials so that sessions work without a login by hand, including sessions the developer does not start: first the Claude token, later the GitHub App's key. A host's cloud-init is kept by Hetzner, and its OpenTofu state is a plain file on the developer's machine. How does a credential reach a host, and how does a running session see a new one?

## Decision Drivers

* A credential is never stored with Hetzner or in OpenTofu state
* A replaced credential reaches running sessions without creating them again
* The CLI already drives the host through its Kubernetes API

## Considered Options

* A Kubernetes Secret, written by the CLI through the API and mounted into sessions as a directory
* A file on the host's volume, written by the CLI over SSH
* cloud-init or an OpenTofu variable

## Decision Outcome

Chosen option: "A Kubernetes Secret, written by the CLI through the API and mounted into sessions as a directory", because Kubernetes keeps a mounted Secret directory current in running pods, it keeps credentials apart from the shared login directories, and the CLI needs no way into the host beside the API. Secrets are encrypted at rest by k3s.

It shaped the views `containers`, `createHost` and `giveClaudeToken`.

### Consequences

* Good, because a new credential reaches running sessions within a minute
* Good, because nothing secret is in cloud-init or in OpenTofu state
* Bad, because a single file mounted on its own, by Kubernetes or into the dev container, stays at the old value: the mount is always the directory
* Bad, because sessions created before a credential's mount existed never see it

## Pros and Cons of the Options

### A file on the host's volume, written by the CLI over SSH

* Good, because it needs nothing from Kubernetes
* Bad, because it sits beside the shared logins, readable like them, with no encryption at rest

### cloud-init or an OpenTofu variable

* Bad, because Hetzner keeps the server's user data, and the state holds the value in plain text
* Bad, because cloud-init runs at the first boot only, so a replaced credential never reaches the host (ADR 0005)
