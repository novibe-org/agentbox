@id:issue-questions
Feature: Answer questions on the issue
  As a developer with a host of my own
  I want NoVibe to ask on the issue what only I can decide, and to carry on once I reply there
  So that work goes on from wherever I am, without me opening the session
  NoVibe asks a round of questions in one comment, numbered, so one reply answers them all.

  Scenario: NoVibe asks the developer on the issue
    Given developer "dev-42" put the label "novibe" on issue 12 "Export orders as CSV" of "acme/app"
    And "dev-42" has not opened its session "app-12"
    When NoVibe needs to know which orders to export
    Then "acme-agent" asks on issue 12 "Which orders go into the export?", with "Last month" recommended over "All orders"
    And issue 12 has the label "novibe:waiting" and is assigned to "dev-42"

  Scenario: NoVibe carries on with the developer's reply
    Given NoVibe asked "dev-42" on issue 12 of "acme/app" "Which orders go into the export?"
    When "dev-42" replies "All orders, but without the cancelled ones" on issue 12
    Then within a minute issue 12 no longer has the label "novibe:waiting"
    And the next question by "acme-agent" on issue 12 is "Which columns does the export have?"
    And issue 12 has only one comment that asks which orders to export

  Scenario: Someone else's reply does not answer NoVibe's question
    Given NoVibe asked "dev-42" on issue 12 of "acme/app" "Which orders go into the export?"
    When "dev-24" replies "Only my own orders" on issue 12
    Then issue 12 still has the label "novibe:waiting"
    And "acme-agent" asks nothing further on issue 12
