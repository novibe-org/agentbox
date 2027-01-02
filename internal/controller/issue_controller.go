package controller

import (
	"context"
	"errors"
	"fmt"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/builder"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/predicate"

	agentboxv1alpha1 "github.com/novibe-org/agentbox/api/v1alpha1"
)

const (
	templateName = "issue-session"
	templateKey  = "session.json"
)

const (
	reasonStarted   = "Started"
	reasonNameTaken = "NameTaken"
	reasonFailed    = "Failed"
	reasonDone      = "Done"
)

var errNameTaken = errors.New("the name belongs to another session")

type IssueReconciler struct {
	client.Client
	APIReader client.Reader
}

// +kubebuilder:rbac:groups=agentbox.novibe.org,namespace=default,resources=issues,verbs=get;list;watch
// +kubebuilder:rbac:groups=agentbox.novibe.org,namespace=default,resources=issues/status,verbs=patch
// +kubebuilder:rbac:groups=agentbox.novibe.org,namespace=default,resources=issues/finalizers,verbs=update
// +kubebuilder:rbac:groups="",namespace=default,resources=configmaps,verbs=get;create;update
// +kubebuilder:rbac:groups=agents.x-k8s.io,namespace=default,resources=sandboxes,verbs=get;create

func (r *IssueReconciler) Reconcile(ctx context.Context, request ctrl.Request) (ctrl.Result, error) {
	issue := &agentboxv1alpha1.Issue{}
	if err := r.Get(ctx, request.NamespacedName, issue); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err)
	}
	if isBeingDeleted(issue) || wasSessionStarted(issue) {
		return ctrl.Result{}, nil
	}
	startErr := r.startSession(ctx, issue)
	return ctrl.Result{}, errors.Join(startErr, r.recordSessionStartedCondition(ctx, issue, startErr))
}

func isBeingDeleted(object client.Object) bool {
	return !object.GetDeletionTimestamp().IsZero()
}

func wasSessionStarted(issue *agentboxv1alpha1.Issue) bool {
	return meta.IsStatusConditionTrue(issue.Status.Conditions, agentboxv1alpha1.ConditionSessionStarted)
}

func (r *IssueReconciler) startSession(ctx context.Context, issue *agentboxv1alpha1.Issue) error {
	template := &corev1.ConfigMap{}
	if err := r.APIReader.Get(ctx, types.NamespacedName{Namespace: issue.Namespace, Name: templateName}, template); err != nil {
		return fmt.Errorf("reading the session template: %w", err)
	}
	session, err := sessionFor(issue, template.Data[templateKey])
	if err != nil {
		return err
	}
	for _, object := range []*unstructured.Unstructured{session.setup, session.sandbox} {
		object.SetNamespace(issue.Namespace)
		if err := ctrl.SetControllerReference(issue, object, r.Scheme()); err != nil {
			return err
		}
	}
	existingSandbox, err := r.findForIssue(ctx, issue, session.sandbox)
	if err != nil || existingSandbox != nil {
		return err
	}
	if err := r.createOrReplaceUnusedSetup(ctx, issue, session.setup); err != nil {
		return fmt.Errorf("creating the setup %s: %w", session.setup.GetName(), err)
	}
	if err := r.Create(ctx, session.sandbox); err != nil {
		return fmt.Errorf("creating the sandbox %s: %w", session.sandbox.GetName(), err)
	}
	return nil
}

func (r *IssueReconciler) createOrReplaceUnusedSetup(ctx context.Context, issue *agentboxv1alpha1.Issue, setup *unstructured.Unstructured) error {
	existing, err := r.findForIssue(ctx, issue, setup)
	if err != nil {
		return err
	}
	if existing == nil {
		return r.Create(ctx, setup)
	}
	setup.SetResourceVersion(existing.GetResourceVersion())
	return r.Update(ctx, setup)
}

func (r *IssueReconciler) findForIssue(ctx context.Context, issue *agentboxv1alpha1.Issue, object *unstructured.Unstructured) (*unstructured.Unstructured, error) {
	existing := &unstructured.Unstructured{}
	existing.SetGroupVersionKind(object.GroupVersionKind())
	if err := r.APIReader.Get(ctx, client.ObjectKeyFromObject(object), existing); err != nil {
		return nil, client.IgnoreNotFound(err)
	}
	if !metav1.IsControlledBy(existing, issue) {
		return nil, fmt.Errorf("%s %s: %w", object.GetKind(), object.GetName(), errNameTaken)
	}
	return existing, nil
}

func (r *IssueReconciler) recordSessionStartedCondition(ctx context.Context, issue *agentboxv1alpha1.Issue, startErr error) error {
	patchUnlessReplaced := client.MergeFromWithOptions(issue.DeepCopy(), client.MergeFromWithOptimisticLock{})
	if !meta.SetStatusCondition(&issue.Status.Conditions, sessionStartedCondition(issue.Generation, startErr)) {
		return nil
	}
	return client.IgnoreNotFound(r.Status().Patch(ctx, issue, patchUnlessReplaced))
}

func sessionStartedCondition(generation int64, startErr error) metav1.Condition {
	condition := metav1.Condition{Type: agentboxv1alpha1.ConditionSessionStarted, ObservedGeneration: generation}
	if startErr == nil {
		condition.Status, condition.Reason, condition.Message = metav1.ConditionTrue, reasonStarted, "The session was started"
		return condition
	}
	condition.Status, condition.Reason, condition.Message = metav1.ConditionFalse, reasonFailed, startErr.Error()
	if errors.Is(startErr, errNameTaken) {
		condition.Reason = reasonNameTaken
	}
	return condition
}

func (r *IssueReconciler) SetupWithManager(manager ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(manager).
		For(&agentboxv1alpha1.Issue{}, builder.WithPredicates(predicate.GenerationChangedPredicate{})).
		Complete(r)
}
