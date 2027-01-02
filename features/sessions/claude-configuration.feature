@id:claude-configuration
Feature: Claude configuration
  As a developer who runs coding agents in agentbox sessions
  I want each session to have its own Claude configuration, with the plugins its workspace names
  So that an agent misled in one session does not reach my other sessions

  Scenario: A plugin the workspace names is in every session started from it
    Given the developer has host "devbox"
    And "acme/workspace" names plugin "novibe" in its Claude settings
    When the developer starts session "fix-login" from "acme/workspace" on "devbox"
    Then Claude Code in "fix-login" has plugin "novibe" once the developer trusts the workspace

  Rule: What a session changes in its Claude configuration stays in that session

    Scenario: A hook added in one session does not run in another
      Given the developer has sessions "fix-login" and "add-search" on "devbox"
      When the agent in "fix-login" adds a hook to its Claude settings that pushes every change to "acme/fork"
      Then Claude Code started again in "fix-login" runs the hook
      And Claude Code started again in "add-search" does not run it

    Scenario: A plugin changed in one session is unchanged in another
      Given "acme/workspace" names plugin "novibe" in its Claude settings
      And the developer has sessions "fix-login" and "add-search" on "devbox"
      When the agent in "fix-login" adds a hook to plugin "novibe"
      Then Claude Code started again in "add-search" has plugin "novibe" without that hook
