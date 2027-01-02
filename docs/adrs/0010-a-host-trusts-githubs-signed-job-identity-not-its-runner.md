---
status: accepted
date: 2026-12-23
decision-makers: Stefan Stührmann
---

# A host trusts GitHub's signed job identity, not its runner

## Context and Problem Statement

A label on a GitHub issue is to start a session on the host owner's own host, where the Claude token stays. A self-hosted GitHub Actions runner on the host brings the job there without opening a port. But a runner runs whatever a workflow says: anyone with write access to a repo, and on a public repo anyone whose pull request workflow is approved, can aim a job at it. How does a host start work for GitHub without giving those jobs its credentials or its sessions?

## Decision Drivers

* Only the host owner starts work on their host, in repos shared with other host owners too
* The Claude token is never in GitHub, nor within reach of a job
* The host opens no port
* agentbox does not rebuild what an existing tool does better

## Considered Options

* A runner without rights, and a Kubernetes API that checks GitHub's OpenID Connect token of the job
* A runner with a job-started hook that refuses other jobs
* A runner group restricted to agentbox's workflow
* A service of our own on the host that polls GitHub for labelled issues

## Decision Outcome

Chosen option: "A runner without rights, and a Kubernetes API that checks GitHub's OpenID Connect token of the job", because the check then does not run where the untrusted code runs, and both sides of it are existing standards.

The Actions Runner Controller runs each job in a new pod that holds no credential of the host, and that a NetworkPolicy keeps from the sessions, the host and the tailnet, apart from the Kubernetes API. The API accepts a job's token only when GitHub signed it for this host (`aud`), and its claims name the host owner's account (`actor_id`, which survives a renamed login), an issue as the event (`event_name`), the first attempt of the run (`run_attempt`), a repo the host's GitHub App is installed on (`repository_id`) and agentbox's reusable workflow at the release the host was given (`job_workflow_ref`). RBAC lets that identity read the host's session template and create a session from it, and nothing else. As creating a pod is as good as being root on the host, a ValidatingAdmissionPolicy compares what it creates with the template, for an issue of the repo in the token. It does not use Helm, which keeps its releases in Secrets and would need to list every Secret beside the sessions. The agent runs in the session, never in the job.

ADR 0013 changes what the identity may do: it creates an `Issue` resource, from which the host's own controller starts the session, and can no longer read the template or create a session. The policy then only compares the issue's link with the repo in the token.

Since 2027-01-02 the same check lets in the host owner's replies to a question (ADR 0012). The API also accepts `issue_comment` as the event and gives such a job an identity of its own, by `event_name`. That identity may create an `IssueComment` resource and nothing else, and the one for labels may not create it. An admission policy of its own compares the issue's link with the repo in the token. No claim names the issue or the comment, so for these the host trusts agentbox's workflow, as it does for a label. The job reaches no running session.

It refines ADR 0007 and ADR 0009: the runner's controller reads the GitHub App's key from a copy in its own namespace, made on the host. It departs from ADR 0006 in one point: the CLI configures k3s over SSH and not through OpenTofu, as the configuration names the developer and their repos and changes with them. It shaped the views `containers`, `deployment`, `startSessionFromIssue` and `answerQuestion`.

### Consequences

* Good, because a job that is not the owner's gets an empty pod, and no session
* Good, because each host owner has their own runner and their own Claude token, in shared repos too
* Good, because GitHub queues a job for up to 24 hours while the host is off, and shows its log
* Bad, because other people's jobs can still use the host's processor and network until their pod ends
* Bad, because the GitHub App needs the organization permission to manage self-hosted runners, and the organization has to allow its runners to public repos, which GitHub advises against
* Bad, because the agentbox repo is trusted: whoever can move its release tags can start sessions on the hosts that accept them
* Bad, because a session started for an issue is no Helm release, so the CLI removes it in its own way
* Bad, because a host accepts one release of the workflow and the repos the app had when it was updated, so a new release or repo needs the host updated again
* Bad, because a host's Kubernetes API restarts the first time it is told to take issues
* Bad, because two long jobs of other people keep the owner's own waiting, as a host runs two at a time

### Confirmation

A spike on the Kubernetes 1.36 API server with this configuration accepted the owner's job and refused eleven others, among them another account, another event, another workflow or ref, another host's audience and a forged signature; the accepted job could not read Secrets. Its tokens were signed by a stand-in for GitHub. k3s then judged GitHub's own tokens the same way in GitHub's CI, where a pod kept running through the restart. On the 1.36 API server the policy accepted the workflow's own session and refused eighteen altered ones, such as one with the host's disk or the app's key in it. A job on a real runner is still to be confirmed on a real host.

The identity and the policy for replies were tried the same way on 2027-01-02; ADR 0012 has the results.

## Pros and Cons of the Options

### A runner with a job-started hook that refuses other jobs

* Good, because it needs nothing from Kubernetes
* Bad, because a failed hook does not stop the job: steps with `if: always()` run after it
* Bad, because GitHub's own design of the hook rules it out for security

### A runner group restricted to agentbox's workflow

* Good, because GitHub never sends another workflow's job to the host
* Bad, because GitHub documents it for Enterprise Cloud only
* Bad, because it does not look at who set the label

### A service of our own on the host that polls GitHub for labelled issues

* Good, because no foreign job ever reaches the host, and repos need no workflow
* Bad, because the queue, the retries and the logs are ours to build and maintain
