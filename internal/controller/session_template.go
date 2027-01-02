package controller

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	agentboxv1alpha1 "github.com/novibe-org/agentbox/api/v1alpha1"
)

const (
	setupKind   = "ConfigMap"
	issueFile   = "issue.md"
	sandboxKind = "Sandbox"
	setupSuffix = "-setup"
)

const (
	sessionPlaceholder    = "agentbox-issue-session"
	repositoryPlaceholder = "agentbox-issue-repository"
	numberPlaceholder     = "agentbox-issue-number"
)

type sessionObjects struct {
	setup, sandbox *unstructured.Unstructured
}

func sessionFor(issue *agentboxv1alpha1.Issue, template string) (sessionObjects, error) {
	repository, number, err := repositoryAndNumber(issue.Spec.URL)
	if err != nil {
		return sessionObjects{}, err
	}
	var contents []map[string]any
	if err := json.Unmarshal([]byte(template), &contents); err != nil {
		return sessionObjects{}, fmt.Errorf("the session template is no list of objects: %w", err)
	}
	issueValues := strings.NewReplacer(sessionPlaceholder, issue.Name, repositoryPlaceholder, repository, numberPlaceholder, number)
	objects := map[string]*unstructured.Unstructured{}
	for _, content := range contents {
		object := &unstructured.Unstructured{Object: withReplacedStrings(content, issueValues).(map[string]any)}
		objects[object.GetKind()] = object
	}
	filled := sessionObjects{setup: objects[setupKind], sandbox: objects[sandboxKind]}
	if filled.setup == nil || filled.sandbox == nil {
		return sessionObjects{}, fmt.Errorf("the session template needs a %s and a %s", setupKind, sandboxKind)
	}
	return filled, addIssueText(filled.setup, issue)
}

func addIssueText(setup *unstructured.Unstructured, issue *agentboxv1alpha1.Issue) error {
	text := fmt.Sprintf("# %s\n\n%s\n", visibleText(issue.Spec.Title), visibleText(issue.Spec.Body))
	if err := unstructured.SetNestedField(setup.Object, text, "data", issueFile); err != nil {
		return fmt.Errorf("the setup in the session template has no data: %w", err)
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
