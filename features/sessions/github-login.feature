@id:github-login
Feature: GitHub login
  As a developer who runs coding agents in agentbox sessions
  I want the sessions on my host to reach GitHub as my GitHub App
  So that an agent's work shows as the agent's, and reaches only the repos I installed the app on

  Scenario: An agent's pull request comes from the developer's GitHub App
    Given the developer has host "devbox" with their GitHub App "acme-agent", installed on "acme/app"
    And session "fix-login" runs on "devbox" from "acme/workspace"
    When the agent in "fix-login" commits a fix to "acme/app" and opens a pull request
    Then the pull request on "acme/app" is opened by "acme-agent", not by the developer
    And the commit in it is authored by "acme-agent"

  Scenario: A push to a repo without the GitHub App is refused, even with the developer's own login on the host
    Given the developer has host "devbox" with their GitHub App "acme-agent", not installed on "acme/billing"
    And the developer has logged in to GitHub as themselves on "devbox"
    When the agent in session "fix-login" on "devbox" pushes a branch to "acme/billing"
    Then the agent is told "acme-agent" is not installed on "acme/billing"
    And "acme/billing" has no new branch

  Scenario: On a host without a GitHub App, one login by hand serves every session
    Given the developer has host "devbox" without a GitHub App
    And the developer has logged in to GitHub as themselves in session "fix-login" on "devbox"
    When the agent in session "add-search" on "devbox" commits a fix to "acme/app" and opens a pull request
    Then the pull request on "acme/app" is opened by the developer
    And the commit in it is authored by the developer

  Scenario: A session open for longer than an hour still reaches GitHub
    Given the developer has host "devbox" with their GitHub App "acme-agent", installed on "acme/app"
    And session "fix-login" on "devbox" has been open for 3 hours
    When the agent in "fix-login" pushes a branch to "acme/app"
    Then "acme/app" has the new branch, pushed by "acme-agent"

  @backlog
  Scenario: A running host gets the developer's GitHub App
    Given the developer has host "devbox" without a GitHub App, with session "fix-login" on it
    When the developer gives "devbox" their GitHub App "acme-agent", installed on "acme/app"
    Then a pull request the agent in "fix-login" opens on "acme/app" afterwards is opened by "acme-agent"

  @backlog
  Scenario: A session works in repos of two accounts
    Given the developer has host "devbox" with their GitHub App "acme-agent", installed on "acme/app" and "dev-42/notes"
    When the agent in session "fix-login" on "devbox" pushes a branch to "acme/app" and one to "dev-42/notes"
    Then both repos have their new branch, pushed by "acme-agent"

  @backlog
  Scenario: A private workspace opens on a new host without a login by hand
    Given the developer has new host "devbox" with their GitHub App "acme-agent", installed on the private repo "acme/workspace"
    And nobody has logged in to GitHub on "devbox"
    When the developer starts session "fix-login" from "acme/workspace" on "devbox"
    Then session "fix-login" opens with "acme/app" checked out by the workspace's setup

  Scenario: The developer who started a session is co-author of its commits
    Given the developer has host "devbox" with their GitHub App "acme-agent", installed on "acme/app"
    And developer "dev-42" started session "fix-login" on "devbox"
    When the agent in "fix-login" commits a fix to "acme/app" and opens a pull request
    Then the commit in it is authored by "acme-agent", with "dev-42" as co-author

  Scenario: Without a co-author set, the GitHub user in the developer's git config is used
    Given the developer has host "devbox" with their GitHub App "acme-agent", installed on "acme/app"
    And the developer's git config names GitHub user "dev-42"
    When the agent in session "fix-login" on "devbox" commits a fix to "acme/app" and opens a pull request
    Then the commit in it is authored by "acme-agent", with "dev-42" as co-author

  Scenario: A co-author GitHub does not know is left out, with a warning
    Given the developer has host "devbox" with their GitHub App "acme-agent", installed on "acme/app"
    When the developer starts session "fix-login" on "devbox" with co-author "dev-24", whom GitHub does not know
    Then the developer is warned that GitHub has no user "dev-24"
    And a commit in "fix-login" has no co-author

  @backlog
  Scenario: A session started on someone else's behalf names that person as co-author
    Given the developer has host "devbox" with their GitHub App "acme-agent", installed on "acme/app"
    And developer "dev-42" started session "fix-login" on "devbox" on behalf of "dev-7"
    When the agent in "fix-login" commits a fix to "acme/app" and opens a pull request
    Then the commit in it is authored by "acme-agent", with "dev-7" as co-author and not "dev-42"
