@id:issue-start
Feature: Start on an issue
  As a developer with a host of my own
  I want NoVibe to start on an issue there when I label it, whoever filed it
  So that work begins without me opening a session, and only when I say so

  Scenario: NoVibe starts on an issue the developer labels
    Given developer "dev-42" has host "devbox" with their GitHub App "acme-agent", installed on "acme/app"
    And "acme/app" has issue 12 "Export orders as CSV"
    When "dev-42" puts the label "novibe" on issue 12
    Then within a minute "acme-agent" comments on issue 12 that NoVibe has started in session "app-12"
    And "dev-42" can open session "app-12" on "devbox"

  Scenario: The developer gets a spec to agree as a draft pull request
    Given NoVibe has started on issue 12 "Export orders as CSV" of "acme/app" in session "app-12"
    When NoVibe has finished the spec
    Then "acme/app" has a draft pull request by "acme-agent" with a spec for "Export orders as CSV"
    And the pull request links issue 12 and lists what NoVibe assumed

  Scenario Outline: An issue someone else labels does not start on the developer's host
    Given developer "dev-42" has host "devbox" with their GitHub App "acme-agent", installed on "acme/app"
    When "<labeller>" files issue 13 "Totals are off by a cent" on "acme/app" with the label "novibe"
    Then "devbox" has no session "app-13"
    And issue 13 has no comment by "acme-agent"

    Examples:
      | labeller    |
      | dev-24      |
      | bug-scanner |

  @backlog
  Scenario: Labelling an issue again does not start NoVibe on it twice
    Given NoVibe has started on issue 12 of "acme/app" in session "app-12"
    When "dev-42" takes the label "novibe" off issue 12 and puts it on again
    Then issue 12 still has one comment that NoVibe has started

  @backlog
  Scenario: NoVibe splits an issue and starts on the smaller ones
    Given developer "dev-42" put the label "novibe" on issue 12 "Export orders as CSV" of "acme/app"
    When NoVibe splits issue 12 into "Export one order", "Export a month of orders" and "Choose the columns"
    Then "acme/app" has the three new issues, each linked to issue 12
    And NoVibe comments on each of the three that it has started
