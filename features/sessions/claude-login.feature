@id:claude-login
Feature: Claude login
  As a developer who runs coding agents in agentbox sessions
  I want every session on my host to run Claude Code on my subscription from the start
  So that no session needs a login by hand, including the ones I do not start myself

  Scenario: A session on a host with the developer's Claude token runs Claude without a login
    Given the developer has created host "devbox" with their Claude token
    When session "fix-login" is started on "devbox" from "acme/workspace"
    Then Claude Code in "fix-login" runs on the developer's subscription without a login

  Scenario: A host created without a token gets the developer's Claude token
    Given the developer has host "devbox" without a Claude token, with session "fix-login" on it
    When the developer gives "devbox" their Claude token
    Then session "add-search" started on "devbox" afterwards runs Claude Code without a login
    And Claude Code started again in "fix-login" runs without a login

  Scenario: On a host without a Claude token, one login by hand serves every session
    Given the developer has host "devbox" without a Claude token
    And the developer has logged in to Claude Code in session "fix-login" on "devbox"
    When session "add-search" is started on "devbox"
    Then Claude Code in "add-search" runs without a login
