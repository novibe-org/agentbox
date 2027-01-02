package v1alpha1

import (
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

const (
	ConditionPosted           = "Posted"
	ConditionSessionSuspended = "SessionSuspended"
	ConditionAnswered         = "Answered"
)

// QuestionSpec is what NoVibe asks at once.
// +kubebuilder:validation:XValidation:rule="self == oldSelf",message="a question does not change"
type QuestionSpec struct {
	// issue is the name of the Issue whose session asks.
	// +required
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=63
	Issue string `json:"issue"`

	// +required
	// +listType=atomic
	// +kubebuilder:validation:MinItems=1
	// +kubebuilder:validation:MaxItems=4
	Questions []QuestionItem `json:"questions"`
}

type QuestionItem struct {
	// +required
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=2048
	Question string `json:"question"`

	// +optional
	MultiSelect bool `json:"multiSelect,omitempty"`

	// +optional
	// +listType=atomic
	// +kubebuilder:validation:MaxItems=4
	Options []QuestionOption `json:"options,omitempty"`
}

type QuestionOption struct {
	// +required
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=200
	Label string `json:"label"`

	// +optional
	// +kubebuilder:validation:MaxLength=1000
	Description string `json:"description,omitempty"`
}

type QuestionStatus struct {
	// commentID is GitHub's number of the comment that asks the question. A later comment answers it.
	// +optional
	CommentID int64 `json:"commentID,omitempty"`

	// postedAt is when the question appeared on the issue.
	// +optional
	PostedAt *metav1.Time `json:"postedAt,omitempty"`

	// +listType=map
	// +listMapKey=type
	// +optional
	Conditions []metav1.Condition `json:"conditions,omitempty"`
}

// Question is what NoVibe asks the host's owner on an issue.
// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:metadata:annotations="helm.sh/resource-policy=keep"
// +kubebuilder:printcolumn:name="Issue",type=string,JSONPath=`.spec.issue`
// +kubebuilder:printcolumn:name="Posted",type=date,JSONPath=`.status.postedAt`
// +kubebuilder:printcolumn:name="Answered",type=string,JSONPath=`.status.conditions[?(@.type=="Answered")].status`
type Question struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	// +required
	Spec QuestionSpec `json:"spec"`
	// +optional
	Status QuestionStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true
type QuestionList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []Question `json:"items"`
}
