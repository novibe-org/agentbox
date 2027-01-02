package controller

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	agentboxv1alpha1 "github.com/novibe-org/agentbox/api/v1alpha1"
)

// issueFile is where chart/setup.sh finds the issue.
const issueFile = "issue.md"

// What the CLI leaves in the session template for an issue's own values.
const (
	sessionPlaceholder    = "agentbox-issue-session"
	repositoryPlaceholder = "agentbox-issue-repository"
	numberPlaceholder     = "agentbox-issue-number"
)

// sessionObjects fills the host's session template in for an issue. The issue's text goes in last, as data.
func sessionObjects(template string, issue *agentboxv1alpha1.Issue) ([]*unstructured.Unstructured, error) {
	repository, number, err := repositoryAndNumber(issue.Spec.URL)
	if err != nil {
		return nil, err
	}
	var contents []map[string]any
	if err := json.Unmarshal([]byte(template), &contents); err != nil {
		return nil, fmt.Errorf("the session template is no list of objects: %w", err)
	}
	issueValues := strings.NewReplacer(sessionPlaceholder, issue.Name, repositoryPlaceholder, repository, numberPlaceholder, number)
	objects := make([]*unstructured.Unstructured, 0, len(contents))
	for _, content := range contents {
		object := &unstructured.Unstructured{Object: withReplacedStrings(content, issueValues).(map[string]any)}
		if object.GetKind() == "ConfigMap" {
			if err := addIssueText(object, issue); err != nil {
				return nil, err
			}
		}
		objects = append(objects, object)
	}
	return objects, nil
}

func addIssueText(setup *unstructured.Unstructured, issue *agentboxv1alpha1.Issue) error {
	text := fmt.Sprintf("# %s\n\n%s\n", issue.Spec.Title, issue.Spec.Body)
	if err := unstructured.SetNestedField(setup.Object, text, "data", issueFile); err != nil {
		return fmt.Errorf("the session template has a ConfigMap without data: %w", err)
	}
	return nil
}

func withReplacedStrings(value any, replacer *strings.Replacer) any {
	switch value := value.(type) {
	case string:
		return replacer.Replace(value)
	case []any:
		replaced := make([]any, len(value))
		for i, item := range value {
			replaced[i] = withReplacedStrings(item, replacer)
		}
		return replaced
	case map[string]any:
		replaced := make(map[string]any, len(value))
		for key, item := range value {
			replaced[key] = withReplacedStrings(item, replacer)
		}
		return replaced
	}
	return value
}

func repositoryAndNumber(link string) (repository, number string, err error) {
	parsed, err := url.Parse(link)
	if err != nil {
		return "", "", fmt.Errorf("the issue's link: %w", err)
	}
	repository, number, found := strings.Cut(strings.TrimPrefix(parsed.Path, "/"), "/issues/")
	if !found {
		return "", "", fmt.Errorf("%s is no link to an issue", link)
	}
	return repository, number, nil
}
