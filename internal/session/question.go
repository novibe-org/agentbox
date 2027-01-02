package session

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/serializer"
	"k8s.io/apimachinery/pkg/util/wait"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/util/retry"

	agentboxv1alpha1 "github.com/novibe-org/agentbox/api/v1alpha1"
)

const (
	hostNamespace = "default"

	requestTimeout = 20 * time.Second
	maxHandover    = 4 * time.Minute

	maxQuestion    = 2048
	maxLabel       = 200
	maxDescription = 1000

	redacted = "[token]"
)

var knownToken = regexp.MustCompile(`(sk-ant-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]+`)

var untilHostAnswers = wait.Backoff{Duration: time.Second, Factor: 2, Steps: 9, Cap: time.Minute}

type HookInput struct {
	TranscriptPath  string            `json:"transcript_path"`
	BackgroundTasks []json.RawMessage `json:"background_tasks"`
	ToolUseID       string            `json:"tool_use_id"`
	ToolInput       struct {
		Questions []agentboxv1alpha1.QuestionItem `json:"questions"`
	} `json:"tool_input"`
}

func (c *Conversation) Question(input *HookInput, secrets []string) *agentboxv1alpha1.Question {
	question := &agentboxv1alpha1.Question{Spec: agentboxv1alpha1.QuestionSpec{Issue: c.Session}}
	question.Name = fmt.Sprintf("question-%x", sha256.Sum256([]byte(c.ID+input.ToolUseID)))[:40]
	for _, item := range input.ToolInput.Questions {
		item.Question = publicText(item.Question, secrets, maxQuestion)
		for i := range item.Options {
			item.Options[i].Label = publicText(item.Options[i].Label, secrets, maxLabel)
			item.Options[i].Description = publicText(item.Options[i].Description, secrets, maxDescription)
		}
		question.Spec.Questions = append(question.Spec.Questions, item)
	}
	return question
}

func publicText(text string, secrets []string, maxCharacters int) string {
	for _, secret := range secrets {
		if secret != "" {
			text = strings.ReplaceAll(text, secret, redacted)
		}
	}
	characters := []rune(knownToken.ReplaceAllString(text, redacted))
	return string(characters[:min(len(characters), maxCharacters)])
}

func ReadSecrets(paths []string) ([]string, error) {
	var secrets []string
	for _, path := range paths {
		secret, err := readIfThere(path)
		if err != nil {
			return nil, err
		}
		secrets = append(secrets, secret)
	}
	return secrets, nil
}

type HostAPI struct {
	Address     string
	Credentials string
}

func (a *HostAPI) Create(ctx context.Context, question *agentboxv1alpha1.Question) error {
	ctx, cancel := context.WithTimeout(ctx, maxHandover)
	defer cancel()
	host, err := a.client()
	if err != nil {
		return err
	}
	return retry.OnError(untilHostAnswers, isHostAway, func() error {
		err := host.Post().Namespace(hostNamespace).Resource("questions").Body(question).Do(ctx).Error()
		if apierrors.IsAlreadyExists(err) {
			return nil
		}
		return err
	})
}

func (a *HostAPI) client() (*rest.RESTClient, error) {
	scheme := runtime.NewScheme()
	if err := agentboxv1alpha1.AddToScheme(scheme); err != nil {
		return nil, err
	}
	config := &rest.Config{Host: a.Address, APIPath: "/apis", BearerTokenFile: filepath.Join(a.Credentials, "token"), Timeout: requestTimeout}
	config.CAFile = filepath.Join(a.Credentials, "ca.crt")
	config.GroupVersion = &agentboxv1alpha1.GroupVersion
	config.NegotiatedSerializer = serializer.NewCodecFactory(scheme).WithoutConversion()
	return rest.RESTClientFor(config)
}

func isHostAway(err error) bool {
	var answer apierrors.APIStatus
	if !errors.As(err, &answer) {
		return true
	}
	code := answer.Status().Code
	return code == http.StatusTooManyRequests || code >= http.StatusInternalServerError
}

func DenyDecision() ([]byte, error) {
	return json.Marshal(map[string]any{"hookSpecificOutput": map[string]any{
		"hookEventName":      "PreToolUse",
		"permissionDecision": "deny",
		"permissionDecisionReason": "Your question goes to the developer on the GitHub issue, as nobody is at the terminal. This is no refusal. " +
			"End your turn now, without assuming an answer. The reply arrives as your next message.",
	}})
}

func AskAgainDecision() ([]byte, error) {
	return json.Marshal(map[string]any{
		"decision": "block",
		"reason":   "The developer is at the terminal now, and your question did not go to the issue. Unless they have answered it, ask it again.",
	})
}
