@id:session-creation
Feature: Session creation
  As a developer who runs coding agents in agentbox sessions
  I want to start a session for a task with one command
  So that every task gets its own workspace on my host

  Scenario: A new session opens with the workspace set up
    Given the developer has host "devbox"
    When the developer starts session "fix-login" from "acme/workspace" on "devbox"
    Then session "fix-login" opens with "acme/app" checked out by the workspace's setup

  Scenario: A session id that is taken is refused
    Given the developer has session "fix-login" on "devbox" with a note in its workspace
    When the developer starts session "fix-login" from "acme/workspace" on "devbox-2"
    Then the developer is told session "fix-login" already exists on "devbox"
    And session "fix-login" opens with its note intact

  Scenario: A session opens from an app that does not have agentbox on its PATH
    Given the developer has host "devbox"
    When the developer starts session "fix-login" from "acme/workspace" on "devbox"
    Then session "fix-login" opens from a terminal app that runs ssh without the developer's PATH

  Scenario: A session from a workspace on agentbox's standard image is ready within a minute
    Given the developer has host "devbox"
    And "acme/workspace" uses agentbox's standard dev container
    When the developer starts session "fix-login" from "acme/workspace" on "devbox"
    Then session "fix-login" opens within a minute

  Scenario: A session from a repo that does not exist is refused
    Given the developer has host "devbox"
    When the developer starts session "fix-login" from "acme/workspce", which does not exist, on "devbox"
    Then the developer is told "acme/workspce" could not be cloned
    And "devbox" has no session "fix-login"

  Scenario: A session whose image cannot be pulled is given up after 2 minutes
    Given the developer has host "devbox", which cannot reach the registry of agentbox's session image
    When the developer starts session "fix-login" from "acme/workspace" on "devbox"
    Then the developer is told after 2 minutes that the session image could not be pulled
    And "devbox" has no session "fix-login"

  @backlog
  Scenario: A session whose setup fails tells the developer why
    Given the setup of "acme/workspace" fails cloning "acme/app"
    When the developer starts session "fix-login" from "acme/workspace" on "devbox"
    Then the developer is told the setup of "fix-login" failed cloning "acme/app"

  @backlog
  Scenario: A session finishes setting up while the laptop sleeps
    Given the developer has host "devbox"
    When the developer starts session "fix-login" from "acme/workspace" on "devbox" and the laptop goes to sleep
    Then session "fix-login" opens with "acme/app" checked out by the workspace's setup
