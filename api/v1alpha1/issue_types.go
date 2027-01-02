package v1alpha1

import (
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// ConditionSessionStarted is true once the session of an issue was started, and stays true when the session is gone.
const ConditionSessionStarted = "SessionStarted"

// IssueSpec is the issue as it was when its label was set.
// +kubebuilder:validation:XValidation:rule="self == oldSelf",message="an issue does not change"
type IssueSpec struct {
	// url links the issue, as https://github.com/acme/app/issues/12.
	// +required
	// +kubebuilder:validation:MaxLength=512
	// +kubebuilder:validation:Pattern=`^https?://[A-Za-z0-9.:-]+/[A-Za-z0-9-]+/[A-Za-z0-9._-]+/issues/[1-9][0-9]*$`
	URL string `json:"url"`

	// title of the issue.
	// +required
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=1024
	Title string `json:"title"`

	// body is the issue's text, in Markdown.
	// +optional
	// +kubebuilder:validation:MaxLength=262144
	Body string `json:"body,omitempty"`
}

// IssueStatus is what was done for an issue.
type IssueStatus struct {
	// conditions of the issue, of the type SessionStarted.
	// +listType=map
	// +listMapKey=type
	// +optional
	Conditions []metav1.Condition `json:"conditions,omitempty"`
}

// Issue is an issue that the host's owner labelled. Its session has its name, and is deleted with it.
// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:metadata:annotations="helm.sh/resource-policy=keep"
// +kubebuilder:printcolumn:name="URL",type=string,JSONPath=`.spec.url`
// +kubebuilder:printcolumn:name="Started",type=string,JSONPath=`.status.conditions[?(@.type=="SessionStarted")].status`
// +kubebuilder:printcolumn:name="Age",type=date,JSONPath=`.metadata.creationTimestamp`
// +kubebuilder:validation:XValidation:rule="self.metadata.name.matches('^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$')",message="the name is no session id: lowercase letters, digits and hyphens, 63 at most"
type Issue struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	// +required
	Spec IssueSpec `json:"spec"`
	// +optional
	Status IssueStatus `json:"status,omitempty"`
}

// IssueList is a list of issues.
// +kubebuilder:object:root=true
type IssueList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []Issue `json:"items"`
}
