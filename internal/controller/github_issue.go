package controller

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/go-github/v90/github"

	agentboxv1alpha1 "github.com/novibe-org/agentbox/api/v1alpha1"
)

const (
	waitingLabel  = "novibe:waiting"
	gitHubTimeout = 30 * time.Second

	zeroWidthNonJoiner = "\u200c"
)

type gitHubIssue struct {
	client     *github.Client
	owner      string
	repository string
	number     int
}

func newGitHubIssue(api, token, link string) (*gitHubIssue, error) {
	fullName, number, err := repositoryAndNumber(link)
	if err != nil {
		return nil, err
	}
	owner, repository, _ := strings.Cut(fullName, "/")
	parsedNumber, err := strconv.Atoi(number)
	if err != nil {
		return nil, fmt.Errorf("%s is no link to an issue: %w", link, err)
	}
	baseURL := strings.TrimSuffix(api, "/") + "/"
	gitHub, err := github.NewClient(github.WithAuthToken(token), github.WithTimeout(gitHubTimeout), github.WithURLs(&baseURL, nil))
	if err != nil {
		return nil, err
	}
	return &gitHubIssue{client: gitHub, owner: owner, repository: repository, number: parsedNumber}, nil
}

func (i *gitHubIssue) markWaitingFor(ctx context.Context, login string) error {
	if _, _, err := i.client.Issues.AddLabelsToIssue(ctx, i.owner, i.repository, i.number, []string{waitingLabel}); err != nil {
		return fmt.Errorf("labelling the issue: %w", err)
	}
	if _, _, err := i.client.Issues.AddAssignees(ctx, i.owner, i.repository, i.number, []string{login}); err != nil {
		return fmt.Errorf("assigning the issue: %w", err)
	}
	return nil
}

func (i *gitHubIssue) unmarkWaiting(ctx context.Context) error {
	response, err := i.client.Issues.RemoveLabelForIssue(ctx, i.owner, i.repository, i.number, waitingLabel)
	if response != nil && response.StatusCode == http.StatusNotFound {
		return nil
	}
	return err
}

func (i *gitHubIssue) postOnce(ctx context.Context, question *agentboxv1alpha1.Question, login string) (time.Time, error) {
	posted, err := i.findPosted(ctx, question)
	if err != nil {
		return time.Time{}, fmt.Errorf("reading the issue's comments: %w", err)
	}
	if posted == nil {
		text := questionComment(question, login)
		if posted, _, err = i.client.Issues.CreateComment(ctx, i.owner, i.repository, i.number, &github.IssueComment{Body: &text}); err != nil {
			return time.Time{}, fmt.Errorf("posting the question: %w", err)
		}
	}
	if posted.CreatedAt == nil {
		return time.Time{}, errors.New("GitHub does not say when the question was posted")
	}
	return posted.CreatedAt.Time, nil
}

func (i *gitHubIssue) findPosted(ctx context.Context, question *agentboxv1alpha1.Question) (*github.IssueComment, error) {
	options := &github.IssueListCommentsOptions{Since: &question.CreationTimestamp.Time}
	for comment, err := range i.client.Issues.ListCommentsIter(ctx, i.owner, i.repository, i.number, options) {
		if err != nil {
			return nil, err
		}
		if strings.HasSuffix(comment.GetBody(), hiddenID(question)) {
			return comment, nil
		}
	}
	return nil, nil
}

func hiddenID(question *agentboxv1alpha1.Question) string {
	return fmt.Sprintf("<!-- agentbox question %s -->", question.UID)
}

func questionComment(question *agentboxv1alpha1.Question, login string) string {
	harmless := strings.NewReplacer("@", "@"+zeroWidthNonJoiner, "<!--", "&lt;!--")
	var text strings.Builder
	for i, item := range question.Spec.Questions {
		fmt.Fprintf(&text, "**%d. %s**", i+1, harmless.Replace(item.Question))
		if item.MultiSelect {
			text.WriteString(" (more than one is fine)")
		}
		text.WriteString("\n")
		for _, option := range item.Options {
			fmt.Fprintf(&text, "- **%s**", harmless.Replace(option.Label))
			if option.Description != "" {
				fmt.Fprintf(&text, ": %s", harmless.Replace(option.Description))
			}
			text.WriteString("\n")
		}
		text.WriteString("\n")
	}
	fmt.Fprintf(&text, "@%s, reply on this issue in your own words, or answer in the terminal: `agentbox open %s`\n\n%s", login, question.Spec.Issue, hiddenID(question))
	return text.String()
}
