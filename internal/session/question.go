package session

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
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

const hostNamespace = "default"

var untilHostAnswers = wait.Backoff{Duration: time.Second, Factor: 2, Steps: 9, Cap: time.Minute}

type HookInput struct {
	ToolUseID string `json:"tool_use_id"`
	ToolInput struct {
		Questions []agentboxv1alpha1.QuestionItem `json:"questions"`
	} `json:"tool_input"`
}

func (c *Conversation) Question(input *HookInput, secrets []string) *agentboxv1alpha1.Question {
	withoutSecrets := secretReplacer(secrets)
	question := &agentboxv1alpha1.Question{Spec: agentboxv1alpha1.QuestionSpec{Issue: c.Session}}
	question.Name = fmt.Sprintf("question-%x", sha256.Sum256([]byte(c.ID+input.ToolUseID)))[:40]
	for _, item := range input.ToolInput.Questions {
		item.Question = withoutSecrets.Replace(item.Question)
		for i := range item.Options {
			item.Options[i].Label = withoutSecrets.Replace(item.Options[i].Label)
			item.Options[i].Description = withoutSecrets.Replace(item.Options[i].Description)
		}
		question.Spec.Questions = append(question.Spec.Questions, item)
	}
	return question
}

func secretReplacer(secrets []string) *strings.Replacer {
	var pairs []string
	for _, secret := range secrets {
		if secret != "" {
			pairs = append(pairs, secret, "[token]")
		}
	}
	return strings.NewReplacer(pairs...)
}

func (c *Conversation) HandOver(ctx context.Context, question *agentboxv1alpha1.Question, credentials string) error {
	host, err := c.hostClient(credentials)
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

func (c *Conversation) hostClient(credentials string) (*rest.RESTClient, error) {
	scheme := runtime.NewScheme()
	if err := agentboxv1alpha1.AddToScheme(scheme); err != nil {
		return nil, err
	}
	config := &rest.Config{Host: c.KubernetesAPI, APIPath: "/apis", BearerTokenFile: filepath.Join(credentials, "token"), Timeout: time.Minute}
	config.CAFile = filepath.Join(credentials, "ca.crt")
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

func EndTurn() ([]byte, error) {
	return json.Marshal(map[string]any{"hookSpecificOutput": map[string]any{
		"hookEventName":      "PreToolUse",
		"permissionDecision": "deny",
		"permissionDecisionReason": "Your question goes to the developer on the GitHub issue, as nobody is at the terminal. This is no refusal. " +
			"End your turn now, without assuming an answer. The reply arrives as your next message.",
	}})
}
