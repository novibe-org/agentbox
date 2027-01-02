package v1alpha1

import (
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// IssueCommentSpec is the comment as it was written.
// +kubebuilder:validation:XValidation:rule="self == oldSelf",message="a comment does not change"
type IssueCommentSpec struct {
	// issueURL links the issue, as https://github.com/acme/app/issues/12.
	// +required
	// +kubebuilder:validation:MaxLength=512
	IssueURL string `json:"issueURL"`

	// id is GitHub's number of the comment. A later comment has a higher one.
	// +required
	// +kubebuilder:validation:Minimum=1
	ID int64 `json:"id"`

	// +required
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=256
	Author string `json:"author"`

	// +required
	CreatedAt metav1.Time `json:"createdAt"`

	// +required
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=65536
	Body string `json:"body"`
}

// IssueComment is a comment of the host's owner on an issue that waits for a reply.
// +kubebuilder:object:root=true
// +kubebuilder:metadata:annotations="helm.sh/resource-policy=keep"
// +kubebuilder:printcolumn:name="Issue",type=string,JSONPath=`.spec.issueURL`
// +kubebuilder:printcolumn:name="Author",type=string,JSONPath=`.spec.author`
// +kubebuilder:printcolumn:name="Created",type=date,JSONPath=`.spec.createdAt`
type IssueComment struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	// +required
	Spec IssueCommentSpec `json:"spec"`
}

// +kubebuilder:object:root=true
type IssueCommentList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []IssueComment `json:"items"`
}
