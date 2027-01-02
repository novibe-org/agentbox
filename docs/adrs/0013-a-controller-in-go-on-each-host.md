---
status: proposed
date: 2027-01-02
decision-makers: Stefan Stührmann
---

# A controller in Go on each host

## Context and Problem Statement

The GitHub job for a labelled issue creates the session's pod itself, in shell, and a strict policy guards it, as creating a pod is as good as being root on the host (ADR 0010). NoVibe is also to ask on the issue and carry on with the reply (issue #53). A prototype of that spread its logic over the job, a script in each session's pod and shell in its container, and forgot an open question with its process. Where does the work between GitHub's issues and the sessions of a host belong?

## Decision Drivers

* The logic is in one place, typed and tested on its own
* A job from GitHub can do as little as possible
* Nothing is lost or done twice when the host or a process restarts
* The host opens no port, and does not poll GitHub
* Contributors find the structure they know from other Kubernetes projects
* agentbox stays a thin layer that one person can maintain

## Considered Options

* A controller of our own in Go, with Kubebuilder
* A controller of our own in TypeScript, or in Rust with kube-rs
* Argo Events
* kro
* The job and scripts in the sessions, as before

## Decision Outcome

Chosen option: "A controller of our own in Go, with Kubebuilder", because bringing what is there in line with what is wanted is what a controller is for, and Go is the language of what agentbox builds on: Kubernetes, k3s, Helm, OpenTofu and Agent Sandbox.

**An issue is a resource.** The job creates an `Issue` with the issue's link, title and text, and can do nothing else. The controller starts the session for it from the host's session template. Questions and replies follow as `Question` and `IssueComment` with issue #53. They and the session belong to their `Issue`, so deleting it deletes them.

**The controller keeps no state of its own, and no state machine.** At each change it compares what is there with what is wanted and does what is missing. What it did is in the status of each resource, as Kubernetes conditions. Two rules keep it from doing something twice:

* A session is started once for an `Issue`. One that is gone is not started again, and a changed template reaches new sessions only.
* What it posts on GitHub carries a hidden id, which it looks for before it posts again.

**One controller runs per host**, in a namespace of its own. Kubernetes and Agent Sandbox still run the sessions, as ADR 0006 decided; the controller only asks them to. A Helm chart holds the controller, its rights and the definitions of its resources. The CLI installs it, with an image that is built with each CLI release and pinned by digest, as the session image is (ADR 0008).

The Go module is at the root of the repo, so that the CLI can move into it (issue #75). Until then, the CLI stays in TypeScript (ADR 0002).

It changes ADR 0010: the job's identity creates an `Issue` in place of a session. It shaped the views `containers`, `deployment` and `startSessionFromIssue`.

### Consequences

* Good, because code that runs in the runner can no longer create a pod
* Good, because the API server keeps issues and what was done for them, so a restart needs no handling of its own
* Good, because other sources and a central queue (issue #72) can create the same resources
* Bad, because the controller may create pods, which is as good as being root on the host, so nothing but its own code may run in it
* Bad, because it is one more service to release and to update on each host
* Bad, because the repo has two languages until the CLI is ported
* Bad, because later versions have to read the resources stored by earlier ones

### Confirmation

The scenarios in `features/issues/` run against the controller on k3s. Each case of what it finds and what it then does is a test against a real API server, with Kubebuilder's `envtest`.

## Pros and Cons of the Options

### A controller of our own in TypeScript, or in Rust with kube-rs

* Good, because TypeScript is the CLI's language today
* Good, because kube-rs brings a controller framework, and Rust finds more mistakes before the program runs
* Bad, because in TypeScript the retry queue and the resource definitions are ours to write
* Bad, because the strengths of Rust, speed and little memory, matter little for a few issues a day, and fewer contributors to Kubernetes projects know it

### Argo Events

* Good, because it creates resources when something happens, without code of ours
* Bad, because it does not keep which question is open, nor match a reply to it, so that logic would still be ours
* Bad, because it brings a message bus, for a few events a day

### kro

* Good, because it turns one resource into several, such as an issue into a session
* Bad, because it manages only Kubernetes resources: it neither posts to GitHub nor matches replies
* Bad, because a changed template reaches running sessions by default

### The job and scripts in the sessions, as before

* Good, because it exists, and there is no service to install
* Bad, because its logic is spread over several places, and its state ends with its process
