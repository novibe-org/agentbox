package controller

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	agentboxv1alpha1 "github.com/novibe-org/agentbox/api/v1alpha1"
)

// The session's setup is a ConfigMap, where charts/session/setup.sh finds the issue as a file.
const (
	setupKind   = "ConfigMap"
	issueFile   = "issue.md"
	sandboxKind = "Sandbox"
)

// What the CLI leaves in the session template for an issue's own values.
const (
	sessionPlaceholder    = "agentbox-issue-session"
	repositoryPlaceholder = "agentbox-issue-repository"
	numberPlaceholder     = "agentbox-issue-number"
)

// session is a session of the host as Kubernetes objects.
type session struct {
	setup, sandbox *unstructured.Unstructured
}

// sessionFor fills the host's session template in for an issue. The issue's text goes in last, as data.
func sessionFor(issue *agentboxv1alpha1.Issue, template string) (session, error) {
	repository, number, err := repositoryAndNumber(issue.Spec.URL)
	if err != nil {
		return session{}, err
	}
	var contents []map[string]any
	if err := json.Unmarshal([]byte(template), &contents); err != nil {
		return session{}, fmt.Errorf("the session template is no list of objects: %w", err)
	}
	issueValues := strings.NewReplacer(sessionPlaceholder, issue.Name, repositoryPlaceholder, repository, numberPlaceholder, number)
	objects := map[string]*unstructured.Unstructured{}
	for _, content := range contents {
		object := &unstructured.Unstructured{Object: withReplacedStrings(content, issueValues).(map[string]any)}
		objects[object.GetKind()] = object
	}
	filled := session{setup: objects[setupKind], sandbox: objects[sandboxKind]}
	if filled.setup == nil || filled.sandbox == nil {
		return session{}, fmt.Errorf("the session template needs a %s and a %s", setupKind, sandboxKind)
	}
	text := fmt.Sprintf("# %s\n\n%s\n", issue.Spec.Title, issue.Spec.Body)
	if err := unstructured.SetNestedField(filled.setup.Object, text, "data", issueFile); err != nil {
		return session{}, fmt.Errorf("the setup in the session template has no data: %w", err)
	}
	return filled, nil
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
