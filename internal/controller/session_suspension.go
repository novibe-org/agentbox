package controller

import (
	"context"
	"fmt"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/novibe-org/agentbox/internal/session"
)

const (
	modeRunning        = "Running"
	modeSuspended      = "Suspended"
	conditionSuspended = "Suspended"
)

var sandboxGVK = schema.GroupVersionKind{Group: "agents.x-k8s.io", Version: "v1beta1", Kind: sandboxKind}

type suspendableSession struct {
	client client.Client
	reader client.Reader
	key    types.NamespacedName
}

func newSandbox() *unstructured.Unstructured {
	sandbox := &unstructured.Unstructured{}
	sandbox.SetGroupVersionKind(sandboxGVK)
	return sandbox
}

func (s *suspendableSession) suspendAt(ctx context.Context, question string) error {
	err := s.updateSetup(ctx, func(data map[string]string) {
		data[session.QuestionFile] = question
		delete(data, session.ReplyFile)
	})
	if err != nil {
		return err
	}
	return s.setOperatingMode(ctx, modeSuspended)
}

func (s *suspendableSession) resumeWith(ctx context.Context, reply string) error {
	err := s.updateSetup(ctx, func(data map[string]string) {
		data[session.ReplyFile] = reply
	})
	if err != nil {
		return err
	}
	return s.setOperatingMode(ctx, modeRunning)
}

func (s *suspendableSession) lastQuestion(ctx context.Context) (question string, hasReply bool, err error) {
	setup, err := s.readSetup(ctx)
	if err != nil {
		return "", false, err
	}
	_, hasReply = setup.Data[session.ReplyFile]
	return setup.Data[session.QuestionFile], hasReply, nil
}

func (s *suspendableSession) readSetup(ctx context.Context) (*corev1.ConfigMap, error) {
	setup := &corev1.ConfigMap{}
	key := types.NamespacedName{Namespace: s.key.Namespace, Name: s.key.Name + setupSuffix}
	if err := s.reader.Get(ctx, key, setup); err != nil {
		return nil, fmt.Errorf("reading the setup of %s: %w", s.key.Name, err)
	}
	return setup, nil
}

func (s *suspendableSession) updateSetup(ctx context.Context, change func(map[string]string)) error {
	setup, err := s.readSetup(ctx)
	if err != nil {
		return err
	}
	change(setup.Data)
	if err := s.client.Update(ctx, setup); err != nil {
		return fmt.Errorf("writing the setup of %s: %w", s.key.Name, err)
	}
	return nil
}

func (s *suspendableSession) setOperatingMode(ctx context.Context, mode string) error {
	sandbox := newSandbox()
	sandbox.SetNamespace(s.key.Namespace)
	sandbox.SetName(s.key.Name)
	patch := client.RawPatch(types.MergePatchType, fmt.Appendf(nil, `{"spec":{"operatingMode":%q}}`, mode))
	if err := s.client.Patch(ctx, sandbox, patch); err != nil {
		return fmt.Errorf("setting %s to %s: %w", s.key.Name, mode, err)
	}
	return nil
}

func (s *suspendableSession) ensureSuspended(ctx context.Context) (bool, error) {
	isSuspended, err := s.isSuspended(ctx)
	if err != nil || isSuspended {
		return isSuspended, err
	}
	return false, s.setOperatingMode(ctx, modeSuspended)
}

func (s *suspendableSession) isSuspended(ctx context.Context) (bool, error) {
	sandbox := newSandbox()
	if err := s.reader.Get(ctx, s.key, sandbox); err != nil {
		return false, fmt.Errorf("reading the sandbox %s: %w", s.key.Name, err)
	}
	mode, _, _ := unstructured.NestedString(sandbox.Object, "spec", "operatingMode")
	return mode == modeSuspended && hasTrueCondition(sandbox, conditionSuspended), nil
}

func hasTrueCondition(object *unstructured.Unstructured, conditionType string) bool {
	conditions, _, _ := unstructured.NestedSlice(object.Object, "status", "conditions")
	for _, condition := range conditions {
		if fields, ok := condition.(map[string]any); ok && fields["type"] == conditionType {
			return fields["status"] == "True"
		}
	}
	return false
}
