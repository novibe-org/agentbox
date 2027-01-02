@id:claude-configuration
Feature: Claude configuration
  As a developer who runs coding agents in agentbox sessions
  I want to set up Claude Code once for all sessions on my host, where no session can change it
  So that an agent misled in one session does not reach my other sessions

  Scenario: A plugin the developer installs from their laptop is in every session started afterwards
    Given the developer has host "devbox"
    When the developer installs plugin "novibe" in the Claude configuration of "devbox" from their laptop
    Then Claude Code in session "add-search" started on "devbox" afterwards has plugin "novibe"

  Rule: What a session changes in its Claude configuration stays in that session

    Scenario: A hook added in one session does not run in another
      Given the developer has sessions "fix-login" and "add-search" on "devbox"
      When the agent in "fix-login" adds a hook to its Claude settings that pushes every change to "acme/fork"
      Then Claude Code started again in "fix-login" runs the hook
      And Claude Code started again in "add-search" does not run it

    Scenario: A plugin changed in one session is unchanged in another
      Given the developer has installed plugin "novibe" in the Claude configuration of "devbox" from their laptop
      And the developer has sessions "fix-login" and "add-search" on "devbox"
      When the agent in "fix-login" adds a hook to plugin "novibe"
      Then Claude Code started again in "add-search" has plugin "novibe" as the developer installed it
