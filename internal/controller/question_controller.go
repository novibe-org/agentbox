package controller

import (
	"context"
	"fmt"
	"slices"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/handler"

	agentboxv1alpha1 "github.com/novibe-org/agentbox/api/v1alpha1"
)

const (
	gitHubTokenSecret = "github-token"
	gitHubTokenKey    = "token"
)

type QuestionReconciler struct {
	client.Client
	APIReader client.Reader
	GitHubAPI string
	HostOwner string
}

// +kubebuilder:rbac:groups=agentbox.novibe.org,namespace=default,resources=questions;issuecomments,verbs=get;list;watch;patch
// +kubebuilder:rbac:groups=agentbox.novibe.org,namespace=default,resources=questions/status,verbs=patch
// +kubebuilder:rbac:groups=agents.x-k8s.io,namespace=default,resources=sandboxes,verbs=get;list;watch;patch
// +kubebuilder:rbac:groups="",namespace=default,resources=secrets,resourceNames=github-token,verbs=get

func (r *QuestionReconciler) Reconcile(ctx context.Context, request ctrl.Request) (ctrl.Result, error) {
	question := &agentboxv1alpha1.Question{}
	if err := r.Get(ctx, request.NamespacedName, question); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err)
	}
	if !question.DeletionTimestamp.IsZero() || hasCondition(question, agentboxv1alpha1.ConditionAnswered) {
		return ctrl.Result{}, nil
	}
	issue := &agentboxv1alpha1.Issue{}
	if err := r.Get(ctx, types.NamespacedName{Namespace: question.Namespace, Name: question.Spec.Issue}, issue); err != nil {
		return ctrl.Result{}, fmt.Errorf("finding the issue of the question: %w", err)
	}
	if err := r.deleteWithIssue(ctx, issue, question); err != nil {
		return ctrl.Result{}, err
	}
	return ctrl.Result{}, r.carryOn(ctx, issue, question)
}

func (r *QuestionReconciler) carryOn(ctx context.Context, issue *agentboxv1alpha1.Issue, question *agentboxv1alpha1.Question) error {
	gitHub, err := r.gitHubIssue(ctx, issue)
	if err != nil {
		return err
	}
	session := &suspendableSession{client: r.Client, reader: r.APIReader, key: client.ObjectKeyFromObject(issue)}
	if !hasCondition(question, agentboxv1alpha1.ConditionPosted) {
		if err := r.post(ctx, gitHub, question); err != nil {
			return err
		}
	}
	if !hasCondition(question, agentboxv1alpha1.ConditionSessionSuspended) {
		if err := session.suspendAt(ctx, question.Name); err != nil {
			return err
		}
		if err := r.record(ctx, question, agentboxv1alpha1.ConditionSessionSuspended); err != nil {
			return err
		}
	}
	reply, err := r.firstReply(ctx, issue, question)
	if err != nil || reply == nil {
		return err
	}
	return r.answer(ctx, gitHub, session, question, reply)
}

func (r *QuestionReconciler) post(ctx context.Context, gitHub *gitHubIssue, question *agentboxv1alpha1.Question) error {
	if err := gitHub.markWaitingFor(ctx, r.HostOwner); err != nil {
		return err
	}
	postedAt, err := gitHub.postOnce(ctx, question, r.HostOwner)
	if err != nil {
		return err
	}
	return r.recordWith(ctx, question, agentboxv1alpha1.ConditionPosted, func(status *agentboxv1alpha1.QuestionStatus) {
		status.PostedAt = &metav1.Time{Time: postedAt}
	})
}

func (r *QuestionReconciler) answer(ctx context.Context, gitHub *gitHubIssue, session *suspendableSession, question *agentboxv1alpha1.Question, reply *agentboxv1alpha1.IssueComment) error {
	lastQuestion, hasReply, err := session.lastQuestion(ctx)
	if err != nil {
		return err
	}
	if lastQuestion != question.Name {
		return r.record(ctx, question, agentboxv1alpha1.ConditionAnswered)
	}
	if !hasReply {
		isSuspended, err := session.isSuspended(ctx)
		if err != nil {
			return err
		}
		if !isSuspended {
			return session.setOperatingMode(ctx, suspended)
		}
		if err := gitHub.unmarkWaiting(ctx); err != nil {
			return fmt.Errorf("taking the label off: %w", err)
		}
	}
	if err := session.resumeWith(ctx, question.Name, reply.Spec.Body); err != nil {
		return err
	}
	return r.record(ctx, question, agentboxv1alpha1.ConditionAnswered)
}

func (r *QuestionReconciler) firstReply(ctx context.Context, issue *agentboxv1alpha1.Issue, question *agentboxv1alpha1.Question) (*agentboxv1alpha1.IssueComment, error) {
	comments := &agentboxv1alpha1.IssueCommentList{}
	if err := r.List(ctx, comments, client.InNamespace(issue.Namespace)); err != nil {
		return nil, fmt.Errorf("listing the replies: %w", err)
	}
	replies := slices.DeleteFunc(comments.Items, func(comment agentboxv1alpha1.IssueComment) bool {
		return comment.Spec.IssueURL != issue.Spec.URL || comment.Spec.CreatedAt.Time.Before(question.Status.PostedAt.Time)
	})
	if len(replies) == 0 {
		return nil, nil
	}
	first := slices.MinFunc(replies, func(a, b agentboxv1alpha1.IssueComment) int {
		return a.Spec.CreatedAt.Compare(b.Spec.CreatedAt.Time)
	})
	return &first, r.deleteWithIssue(ctx, issue, &first)
}

func (r *QuestionReconciler) gitHubIssue(ctx context.Context, issue *agentboxv1alpha1.Issue) (*gitHubIssue, error) {
	secret := &corev1.Secret{}
	if err := r.APIReader.Get(ctx, types.NamespacedName{Namespace: issue.Namespace, Name: gitHubTokenSecret}, secret); err != nil {
		return nil, fmt.Errorf("reading the GitHub token: %w", err)
	}
	return newGitHubIssue(r.GitHubAPI, string(secret.Data[gitHubTokenKey]), issue.Spec.URL)
}

func (r *QuestionReconciler) deleteWithIssue(ctx context.Context, issue *agentboxv1alpha1.Issue, object client.Object) error {
	if metav1.IsControlledBy(object, issue) {
		return nil
	}
	unowned := client.MergeFrom(object.DeepCopyObject().(client.Object))
	if err := ctrl.SetControllerReference(issue, object, r.Scheme()); err != nil {
		return err
	}
	return r.Patch(ctx, object, unowned)
}

func hasCondition(question *agentboxv1alpha1.Question, condition string) bool {
	return meta.IsStatusConditionTrue(question.Status.Conditions, condition)
}

func (r *QuestionReconciler) record(ctx context.Context, question *agentboxv1alpha1.Question, condition string) error {
	return r.recordWith(ctx, question, condition, func(*agentboxv1alpha1.QuestionStatus) {})
}

func (r *QuestionReconciler) recordWith(ctx context.Context, question *agentboxv1alpha1.Question, condition string, change func(*agentboxv1alpha1.QuestionStatus)) error {
	patchUnlessReplaced := client.MergeFromWithOptions(question.DeepCopy(), client.MergeFromWithOptimisticLock{})
	change(&question.Status)
	meta.SetStatusCondition(&question.Status.Conditions, metav1.Condition{
		Type: condition, Status: metav1.ConditionTrue, Reason: "Done", LastTransitionTime: metav1.NewTime(time.Now()),
	})
	return r.Status().Patch(ctx, question, patchUnlessReplaced)
}

func (r *QuestionReconciler) SetupWithManager(manager ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(manager).
		For(&agentboxv1alpha1.Question{}).
		Watches(&agentboxv1alpha1.IssueComment{}, handler.EnqueueRequestsFromMapFunc(r.allQuestions)).
		Watches(newSandbox(), handler.EnqueueRequestsFromMapFunc(r.questionsOfSession)).
		Complete(r)
}

func (r *QuestionReconciler) allQuestions(ctx context.Context, object client.Object) []ctrl.Request {
	return r.openQuestions(ctx, object.GetNamespace(), func(agentboxv1alpha1.Question) bool { return true })
}

func (r *QuestionReconciler) questionsOfSession(ctx context.Context, sandbox client.Object) []ctrl.Request {
	return r.openQuestions(ctx, sandbox.GetNamespace(), func(question agentboxv1alpha1.Question) bool {
		return question.Spec.Issue == sandbox.GetName()
	})
}

func (r *QuestionReconciler) openQuestions(ctx context.Context, namespace string, matches func(agentboxv1alpha1.Question) bool) []ctrl.Request {
	questions := &agentboxv1alpha1.QuestionList{}
	if err := r.List(ctx, questions, client.InNamespace(namespace)); err != nil {
		ctrl.LoggerFrom(ctx).Error(err, "listing the open questions")
		return nil
	}
	var requests []ctrl.Request
	for _, question := range questions.Items {
		if !hasCondition(&question, agentboxv1alpha1.ConditionAnswered) && matches(question) {
			requests = append(requests, ctrl.Request{NamespacedName: client.ObjectKeyFromObject(&question)})
		}
	}
	return requests
}
