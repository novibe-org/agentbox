// Package v1alpha1 contains the resources of a host that the controller acts on.
// +kubebuilder:object:generate=true
// +groupName=agentbox.novibe.org
package v1alpha1

import (
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

var (
	// GroupVersion is the group and version of these resources.
	GroupVersion = schema.GroupVersion{Group: "agentbox.novibe.org", Version: "v1alpha1"}

	// SchemeBuilder registers these resources.
	SchemeBuilder = runtime.NewSchemeBuilder(func(scheme *runtime.Scheme) error {
		scheme.AddKnownTypes(GroupVersion, &Issue{}, &IssueList{})
		metav1.AddToGroupVersion(scheme, GroupVersion)
		return nil
	})

	// AddToScheme adds these resources to a scheme.
	AddToScheme = SchemeBuilder.AddToScheme
)
