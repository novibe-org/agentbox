package controller

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	apiextensionsv1 "k8s.io/apiextensions-apiserver/pkg/apis/apiextensions/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/client-go/kubernetes/scheme"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/interceptor"
	"sigs.k8s.io/controller-runtime/pkg/envtest"

	agentboxv1alpha1 "github.com/novibe-org/agentbox/api/v1alpha1"
)

var (
	api client.WithWatch
)

const template = `[
  {"apiVersion": "v1", "kind": "ConfigMap", "metadata": {"name": "agentbox-issue-session-setup"}, "data": {"setup.sh": "echo %s"}},
  {"apiVersion": "agents.x-k8s.io/v1beta1", "kind": "Sandbox", "metadata": {"name": "agentbox-issue-session"}, "spec": {"env": [
    {"name": "SESSION_REPOSITORY", "value": "https://github.com/agentbox-issue-repository.git"},
    {"name": "SESSION_ISSUE", "value": "agentbox-issue-repository/issues/agentbox-issue-number"}]}}]`

func TestMain(m *testing.M) {
	os.Exit(runWithAPI(m))
}

func runWithAPI(m *testing.M) int {
	environment := &envtest.Environment{
		CRDInstallOptions: envtest.CRDInstallOptions{
			Paths:              []string{filepath.Join("..", "..", "charts", "controller", "templates", "agentbox.novibe.org_issues.yaml"), filepath.Join("..", "..", "charts", "controller", "templates", "agentbox.novibe.org_questions.yaml"), filepath.Join("..", "..", "charts", "controller", "templates", "agentbox.novibe.org_issuecomments.yaml")},
			ErrorIfPathMissing: true,
			CRDs:               []*apiextensionsv1.CustomResourceDefinition{sandboxDefinitionWithAnySpec()},
		},
	}
	config, err := environment.Start()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	defer func() {
		if err := environment.Stop(); err != nil {
			fmt.Fprintln(os.Stderr, err)
		}
	}()
	if err := agentboxv1alpha1.AddToScheme(scheme.Scheme); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if api, err = client.NewWithWatch(config, client.Options{Scheme: scheme.Scheme}); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return m.Run()
}

func sandboxDefinitionWithAnySpec() *apiextensionsv1.CustomResourceDefinition {
	anything := true
	return &apiextensionsv1.CustomResourceDefinition{
		Name: "sandboxes." + sandboxGVK.Group,
		Spec: apiextensionsv1.CustomResourceDefinitionSpec{
			Group: sandboxGVK.Group,
			Names: apiextensionsv1.CustomResourceDefinitionNames{Kind: sandboxGVK.Kind, Plural: "sandboxes"},
			Scope: apiextensionsv1.NamespaceScoped,
			Versions: []apiextensionsv1.CustomResourceDefinitionVersion{{
				Name: sandboxGVK.Version, Served: true, Storage: true,
				Schema: &apiextensionsv1.CustomResourceValidation{OpenAPIV3Schema: &apiextensionsv1.JSONSchemaProps{
					Type: "object", XPreserveUnknownFields: &anything,
				}},
			}},
		},
	}
}

func createHostNamespace(t *testing.T) string {
	t.Helper()
	namespace := &corev1.Namespace{GenerateName: "host-"}
	must(t, api.Create(t.Context(), namespace))
	must(t, api.Create(t.Context(), &corev1.ConfigMap{
		Namespace: namespace.Name, Name: templateName,
		Data: map[string]string{templateKey: fmt.Sprintf(template, "first")},
	}))
	return namespace.Name
}

func issue12(namespace string) *agentboxv1alpha1.Issue {
	return &agentboxv1alpha1.Issue{
		Namespace: namespace, Name: "app-12",
		Spec: agentboxv1alpha1.IssueSpec{
			URL:   "https://github.com/acme/app/issues/12",
			Title: "Export orders as CSV",
			Body:  "As a \"file\".\n$(id) agentbox-issue-session",
		},
	}
}

func setupOf(issue *agentboxv1alpha1.Issue) client.ObjectKey {
	return client.ObjectKey{Namespace: issue.Namespace, Name: issue.Name + setupSuffix}
}

func reconcile(t *testing.T, through client.Client, issue *agentboxv1alpha1.Issue) error {
	t.Helper()
	reconciler := &IssueReconciler{Client: through, APIReader: through}
	_, err := reconciler.Reconcile(t.Context(), ctrl.Request{NamespacedName: client.ObjectKeyFromObject(issue)})
	return err
}

func sandboxOfIssue12(namespace string) *unstructured.Unstructured {
	object := &unstructured.Unstructured{}
	object.SetGroupVersionKind(sandboxGVK)
	object.SetNamespace(namespace)
	object.SetName("app-12")
	return object
}

func storedCondition(t *testing.T, issue *agentboxv1alpha1.Issue) *metav1.Condition {
	t.Helper()
	must(t, api.Get(t.Context(), client.ObjectKeyFromObject(issue), issue))
	condition := meta.FindStatusCondition(issue.Status.Conditions, "SessionStarted")
	if condition == nil {
		t.Fatal("the issue does not say whether its session was started")
	}
	return condition
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestStartsTheSessionWithTheIssue(t *testing.T) {
	issue := issue12(createHostNamespace(t))
	must(t, api.Create(t.Context(), issue))
	must(t, reconcile(t, api, issue))

	session := sandboxOfIssue12(issue.Namespace)
	must(t, api.Get(t.Context(), client.ObjectKeyFromObject(session), session))
	env, _, _ := unstructured.NestedSlice(session.Object, "spec", "env")
	want := `[map[name:SESSION_REPOSITORY value:https://github.com/acme/app.git] map[name:SESSION_ISSUE value:acme/app/issues/12]]`
	if got := fmt.Sprint(env); got != want {
		t.Errorf("the session has %s, not %s", got, want)
	}
	setup := &corev1.ConfigMap{}
	must(t, api.Get(t.Context(), setupOf(issue), setup))
	if got, want := setup.Data[issueFile], "# Export orders as CSV\n\n"+issue.Spec.Body+"\n"; got != want {
		t.Errorf("the session gets the issue %q, not %q", got, want)
	}
	for _, object := range []client.Object{session, setup} {
		if !metav1.IsControlledBy(object, issue) {
			t.Errorf("%s is not deleted with its issue", object.GetName())
		}
	}
	if condition := storedCondition(t, issue); condition.Status != metav1.ConditionTrue {
		t.Errorf("the issue says: %s", condition.Message)
	}
}

func TestDoesNotStartASessionAgainThatIsGone(t *testing.T) {
	issue := issue12(createHostNamespace(t))
	must(t, api.Create(t.Context(), issue))
	must(t, reconcile(t, api, issue))
	must(t, api.Delete(t.Context(), sandboxOfIssue12(issue.Namespace)))
	must(t, reconcile(t, api, issue))

	session := sandboxOfIssue12(issue.Namespace)
	if err := api.Get(t.Context(), client.ObjectKeyFromObject(session), session); !apierrors.IsNotFound(err) {
		t.Errorf("the session is back: %v", err)
	}
}

func TestCarriesOnAfterStoppingAtEachObject(t *testing.T) {
	for _, stopsAfter := range []string{"ConfigMap", "Sandbox"} {
		t.Run(stopsAfter, func(t *testing.T) {
			issue := issue12(createHostNamespace(t))
			must(t, api.Create(t.Context(), issue))
			stopped := false
			stopping := interceptor.NewClient(api, interceptor.Funcs{
				Create: func(ctx context.Context, next client.WithWatch, object client.Object, options ...client.CreateOption) error {
					if stopped {
						return context.Canceled
					}
					stopped = object.GetObjectKind().GroupVersionKind().Kind == stopsAfter
					return next.Create(ctx, object, options...)
				},
				SubResourcePatch: func(context.Context, client.Client, string, client.Object, client.Patch, ...client.SubResourcePatchOption) error {
					return context.Canceled
				},
			})
			if err := reconcile(t, stopping, issue); err == nil {
				t.Fatal("the controller did not stop")
			}
			must(t, reconcile(t, api, issue))
			if condition := storedCondition(t, issue); condition.Status != metav1.ConditionTrue {
				t.Errorf("the issue says: %s", condition.Message)
			}
			sessions := &unstructured.UnstructuredList{}
			sessions.SetGroupVersionKind(sandboxGVK)
			must(t, api.List(t.Context(), sessions, client.InNamespace(issue.Namespace)))
			if len(sessions.Items) != 1 {
				t.Errorf("there are %d sessions", len(sessions.Items))
			}
		})
	}
}

func TestAChangedTemplateReachesNewSessionsOnly(t *testing.T) {
	first := issue12(createHostNamespace(t))
	must(t, api.Create(t.Context(), first))
	must(t, reconcile(t, api, first))
	changed := &corev1.ConfigMap{}
	must(t, api.Get(t.Context(), client.ObjectKey{Namespace: first.Namespace, Name: templateName}, changed))
	changed.Data[templateKey] = fmt.Sprintf(template, "second")
	must(t, api.Update(t.Context(), changed))
	second := issue12(first.Namespace)
	second.Name = "app-14"
	must(t, api.Create(t.Context(), second))
	must(t, reconcile(t, api, first))
	must(t, reconcile(t, api, second))

	for name, want := range map[string]string{"app-12-setup": "echo first", "app-14-setup": "echo second"} {
		setup := &corev1.ConfigMap{}
		must(t, api.Get(t.Context(), client.ObjectKey{Namespace: first.Namespace, Name: name}, setup))
		if got := setup.Data["setup.sh"]; got != want {
			t.Errorf("%s has %q, not %q", name, got, want)
		}
	}
}

func TestLeavesAnotherSessionOfThatNameAlone(t *testing.T) {
	issue := issue12(createHostNamespace(t))
	other := sandboxOfIssue12(issue.Namespace)
	must(t, api.Create(t.Context(), other))
	must(t, api.Create(t.Context(), issue))
	if err := reconcile(t, api, issue); err == nil {
		t.Error("the controller does not try again")
	}

	if condition := storedCondition(t, issue); condition.Status != metav1.ConditionFalse || condition.Reason != "NameTaken" {
		t.Errorf("the issue says %s: %s", condition.Reason, condition.Message)
	}
	must(t, api.Get(t.Context(), client.ObjectKeyFromObject(other), other))
	if len(other.GetOwnerReferences()) != 0 {
		t.Error("the other session now belongs to the issue")
	}
}

func TestSaysWhyASessionDidNotStart(t *testing.T) {
	issue := issue12(createHostNamespace(t))
	must(t, api.Delete(t.Context(), &corev1.ConfigMap{Namespace: issue.Namespace, Name: templateName}))
	must(t, api.Create(t.Context(), issue))
	if err := reconcile(t, api, issue); err == nil {
		t.Error("the controller does not try again")
	}

	condition := storedCondition(t, issue)
	if condition.Status != metav1.ConditionFalse || !strings.Contains(condition.Message, "reading the session template") {
		t.Errorf("the issue says: %s", condition.Message)
	}
}

func TestRefusesWhatIsNoIssue(t *testing.T) {
	namespace := createHostNamespace(t)
	for name, change := range map[string]func(*agentboxv1alpha1.Issue){
		"another page":    func(issue *agentboxv1alpha1.Issue) { issue.Spec.URL = "https://github.com/acme/app/pull/12" },
		"a longer path":   func(issue *agentboxv1alpha1.Issue) { issue.Spec.URL = "https://github.com/acme/app/x/issues/12" },
		"a name with dot": func(issue *agentboxv1alpha1.Issue) { issue.Name = "app.12" },
		"a long name":     func(issue *agentboxv1alpha1.Issue) { issue.Name = strings.Repeat("a", 64) },
	} {
		issue := issue12(namespace)
		change(issue)
		if err := api.Create(t.Context(), issue); !apierrors.IsInvalid(err) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestUsesOneTemplateWhenItChangesHalfway(t *testing.T) {
	issue := issue12(createHostNamespace(t))
	must(t, api.Create(t.Context(), issue))
	stopping := interceptor.NewClient(api, interceptor.Funcs{
		Create: func(ctx context.Context, next client.WithWatch, object client.Object, options ...client.CreateOption) error {
			if object.GetObjectKind().GroupVersionKind() == sandboxGVK {
				return context.Canceled
			}
			return next.Create(ctx, object, options...)
		},
	})
	if err := reconcile(t, stopping, issue); err == nil {
		t.Fatal("the controller did not stop")
	}
	changed := &corev1.ConfigMap{}
	must(t, api.Get(t.Context(), client.ObjectKey{Namespace: issue.Namespace, Name: templateName}, changed))
	changed.Data[templateKey] = fmt.Sprintf(template, "second")
	must(t, api.Update(t.Context(), changed))
	must(t, reconcile(t, api, issue))

	setup := &corev1.ConfigMap{}
	must(t, api.Get(t.Context(), setupOf(issue), setup))
	if got := setup.Data["setup.sh"]; got != "echo second" {
		t.Errorf("the new session has the setup %q of the old template", got)
	}
}

func TestGivesAnotherSessionOfThatNameNoSetup(t *testing.T) {
	issue := issue12(createHostNamespace(t))
	must(t, api.Create(t.Context(), sandboxOfIssue12(issue.Namespace)))
	must(t, api.Create(t.Context(), issue))
	if err := reconcile(t, api, issue); err == nil {
		t.Error("the controller does not try again")
	}

	setup := &corev1.ConfigMap{}
	err := api.Get(t.Context(), setupOf(issue), setup)
	if !apierrors.IsNotFound(err) {
		t.Errorf("the other session now has the issue's setup: %v", err)
	}
}

func TestDoesNotCallAReplacedIssueStarted(t *testing.T) {
	issue := issue12(createHostNamespace(t))
	must(t, api.Create(t.Context(), issue))
	replacement := issue12(issue.Namespace)
	replacing := interceptor.NewClient(api, interceptor.Funcs{
		Create: func(ctx context.Context, next client.WithWatch, object client.Object, options ...client.CreateOption) error {
			if object.GetObjectKind().GroupVersionKind() == sandboxGVK {
				must(t, next.Delete(ctx, issue))
				must(t, next.Create(ctx, replacement))
			}
			return next.Create(ctx, object, options...)
		},
	})
	if err := reconcile(t, replacing, issue); err == nil {
		t.Error("the controller does not try again")
	}

	must(t, api.Get(t.Context(), client.ObjectKeyFromObject(replacement), replacement))
	if meta.IsStatusConditionTrue(replacement.Status.Conditions, "SessionStarted") {
		t.Error("the replacement counts as started, with the session of the issue before it")
	}
}

func TestLeavesASetupAloneThatWasReplacedMeanwhile(t *testing.T) {
	issue := issue12(createHostNamespace(t))
	must(t, api.Create(t.Context(), issue))
	stopping := interceptor.NewClient(api, interceptor.Funcs{
		Create: func(ctx context.Context, next client.WithWatch, object client.Object, options ...client.CreateOption) error {
			if object.GetObjectKind().GroupVersionKind() == sandboxGVK {
				return context.Canceled
			}
			return next.Create(ctx, object, options...)
		},
	})
	if err := reconcile(t, stopping, issue); err == nil {
		t.Fatal("the controller did not stop")
	}
	key := setupOf(issue)
	another := &corev1.ConfigMap{Namespace: key.Namespace, Name: key.Name, Data: map[string]string{"setup.sh": "another"}}
	replacing := interceptor.NewClient(api, interceptor.Funcs{
		Update: func(ctx context.Context, next client.WithWatch, object client.Object, options ...client.UpdateOption) error {
			must(t, next.Delete(ctx, &corev1.ConfigMap{Namespace: key.Namespace, Name: key.Name}))
			must(t, next.Create(ctx, another))
			return next.Update(ctx, object, options...)
		},
	})
	if err := reconcile(t, replacing, issue); err == nil {
		t.Error("the controller does not try again")
	}

	setup := &corev1.ConfigMap{}
	must(t, api.Get(t.Context(), key, setup))
	if got := setup.Data["setup.sh"]; got != "another" {
		t.Errorf("the other session's setup is now %q", got)
	}
}
