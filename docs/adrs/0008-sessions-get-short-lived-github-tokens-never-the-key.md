---
status: accepted
date: 2026-12-22
decision-makers: Stefan Stührmann
---

# Sessions get short-lived GitHub tokens, never the key

## Context and Problem Statement

A GitHub App's private key does not expire and grants everything the app may do, on every account that installed it. ADR 0007 brings credentials to a host as Kubernetes Secrets and mounts them into sessions, where the agent can read them. How do sessions act as the host owner's GitHub App without an agent ever holding its key?

## Decision Drivers

* A compromised session cannot take the app's key with it
* A session keeps working after its token expires, which GitHub sets to one hour
* agentbox does not rebuild what an existing tool does better

## Considered Options

* The External Secrets Operator on the host, which makes tokens from the key
* A CronJob of our own that makes tokens from the key
* The key mounted into sessions, as the Claude token is

## Decision Outcome

Chosen option: "The External Secrets Operator on the host, which makes tokens from the key", because its `GithubAccessToken` generator is what we would write ourselves: it reads the key from one Secret and keeps an installation access token current in another.

It refines ADR 0007: the key reaches the host as a Secret, but sessions mount only the token's. The CLI installs the operator when a host is given a GitHub App, so hosts without one do not run it.

On a host with a GitHub App, the app is the only way sessions get to GitHub: they do not mount the shared GitHub login, and the developer's SSH agent is not forwarded into them.

It shaped the views `containers`, `deployment` and `createHost`.

### Consequences

* Good, because a token leaked from a session ends within an hour, and the key stays on the host
* Good, because a renewed token reaches running sessions through their mounted directory
* Bad, because a host with a GitHub App runs one more controller, which can read every Secret in the sessions' namespace, the Claude token among them
* Bad, because every session on a host gets the same token, for every repo of the installation
* Bad, because a token belongs to one installation, so repos of a second account need a second token
* Bad, because the developer cannot use their SSH keys from inside a session on such a host

## Pros and Cons of the Options

### A CronJob of our own that makes tokens from the key

* Good, because it is lighter to run
* Bad, because the script, its retries and its updates are ours to maintain

### The key mounted into sessions, as the Claude token is

* Good, because it needs nothing else on the host
* Bad, because any agent could use the key from anywhere, until the developer replaces it
