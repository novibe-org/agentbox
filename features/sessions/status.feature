@id:session-status
Feature: Session status
  As a developer with several agentbox sessions open in iTerm2
  I want to see on each tab what Claude is doing
  So that I know which session needs me
  The statuses are iTerm2's own: https://iterm2.com/documentation-session-status.html

  Scenario: The tab shows that Claude is waiting for the developer
    Given Claude is working in session "fix-login", open in iTerm2
    When Claude asks the developer whether it may run "npm install"
    Then the tab of "fix-login" changes from "working" to "waiting"

  Scenario: The tab shows that Claude is done
    Given Claude is working in session "fix-login", open in iTerm2
    When Claude finishes with "The login works again"
    Then the tab of "fix-login" changes from "working" to "done"

  Scenario: The tab shows that Claude stopped with an error
    Given Claude is working in session "fix-login", open in iTerm2
    When Claude stops because Anthropic's API is overloaded
    Then the tab of "fix-login" changes from "working" to "error"
