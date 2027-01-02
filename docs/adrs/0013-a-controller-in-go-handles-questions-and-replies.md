---
status: proposed
date: 2027-01-02
decision-makers: Stefan Stührmann
---

# A controller in Go handles questions and replies

## Context and Problem Statement

NoVibe asks on the issue, and the host owner's reply goes back into the session (ADR 0012). A prototype did the work between the two in a script in each session's pod, next to shell in the container and in the GitHub job. It worked, but its logic had no one place, no types and no tests of its own, and what it knew about an open question was lost with its process. What handles questions and replies on a host?

## Decision Drivers

* The logic is in one place, typed and tested on its own
* An open question survives a restart of the session, the host and whatever handles it
* The host opens no port, and does not poll GitHub
* Contributors find the structure they know from other Kubernetes projects
* agentbox stays a thin layer that one person can maintain

## Considered Options

* A controller of our own in Go, with Kubebuilder
* A controller of our own in TypeScript, or in Rust with kube-rs
* Argo Events
* kro
* The script in each session's pod

## Decision Outcome

Chosen option: "A controller of our own in Go, with Kubebuilder", because keeping a state and acting on its changes is what a controller is for, and Go is the language of what agentbox builds on: Kubernetes, k3s, Helm, OpenTofu and Agent Sandbox.

**A question is a resource.** The session creates a `Question` with the issue's link and what Claude Code asks, and watches it for the answer. The controller posts it on the issue, labels and assigns the issue, and matches the `IssueComment` resources that the GitHub job creates. It writes the answer into the question's status and takes the label off. The session keeps only the hook and what passes the question out of the dev container and the answer in.

**One controller runs per host**, in a namespace of its own. It may read the GitHub App token, and read and update questions and their replies. It creates no pods, so running sessions stays with Kubernetes and Agent Sandbox, as ADR 0006 decided. A Helm chart holds the controller, its rights and the definitions of both resources. The CLI installs it, with an image that is built with each CLI release and pinned by digest, as the session image is (ADR 0008).

The Go module is at the root of the repo, so that the CLI can move into it. Until then, the CLI stays in TypeScript (ADR 0002).

It refines ADR 0012, which still decides how Claude Code runs and which replies count. It shaped the views `containers`, `deployment` and `answerQuestion`.

### Consequences

* Good, because the API server keeps questions and answers, so no process has to remember them
* Good, because a session no longer needs to read replies, only its questions
* Good, because other sources and a central queue (issue #72) can use the same resources
* Good, because starting sessions from a resource (issue #73) has a place to go, if we decide so
* Bad, because it is one more service to release and to update on each host
* Bad, because the repo has two languages until the CLI is ported
* Bad, because `Question` is a second resource type whose stored objects later versions have to read

### Confirmation

The scenarios in `features/issues/questions.feature` run against the controller on k3s. Its matching of replies and its handling of restarts are tested against a real API server with Kubebuilder's `envtest`.

## Pros and Cons of the Options

### A controller of our own in TypeScript, or in Rust with kube-rs

* Good, because TypeScript is the CLI's language today
* Good, because kube-rs brings a controller framework, and Rust finds more mistakes before the program runs
* Bad, because in TypeScript the retry queue and the resource definitions are ours to write
* Bad, because the strengths of Rust, speed and little memory, matter little for a few questions a day, and fewer contributors to Kubernetes projects know it

### Argo Events

* Good, because it creates resources when something happens, without code of ours
* Bad, because it does not keep which question is open, nor match a reply to it, so that logic would still be ours
* Bad, because it brings a message bus, for a few events a day

### kro

* Good, because it turns one resource into several, such as an issue into a session
* Bad, because it manages only Kubernetes resources: it neither posts to GitHub nor matches replies

### The script in each session's pod

* Good, because it exists, and there is no service to install
* Bad, because its logic is spread over four places, and its state ends with its process
