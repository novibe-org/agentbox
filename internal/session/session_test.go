package session

import (
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"

	agentboxv1alpha1 "github.com/novibe-org/agentbox/api/v1alpha1"
)

const (
	conversationUUID = "1b2c"
	resume           = "--resume"
	question1        = "question-1"
	all              = "All"
	sessionID        = "app-12"
)

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func write(t *testing.T, dir, name, text string) {
	t.Helper()
	must(t, os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o700))
	must(t, os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600))
}

func current(t *testing.T, workspaces, setup string) *Conversation {
	t.Helper()
	conversation, err := LoadOrCreateConversation(sessionID, workspaces, setup, "https://10.43.0.1:443")
	must(t, err)
	return conversation
}

func TestKeepsOneConversationThroughRestarts(t *testing.T) {
	workspaces, setup := t.TempDir(), t.TempDir()
	started := current(t, workspaces, setup)
	write(t, setup, QuestionFile, question1)
	write(t, setup, ReplyFile, "All orders\n")
	resumed := current(t, workspaces, setup)
	if started.ID == "" || resumed.ID != started.ID {
		t.Errorf("the conversation %q became %q", started.ID, resumed.ID)
	}
	if resumed.LastQuestion != question1 || resumed.Reply != "All orders" {
		t.Errorf("the resumed session has %+v", resumed)
	}
}

func TestTellsClaudeWhatHappenedSince(t *testing.T) {
	cases := map[string]struct {
		question, reply, transcript string
		want                        []string
	}{
		"a new session":                {want: []string{"--session-id", conversationUUID, workOnIssuePrompt}},
		"a restart while it works":     {transcript: "{}", want: []string{resume, conversationUUID, restartedPrompt}},
		"an open question":             {question: question1, transcript: "{}", want: []string{resume, conversationUUID}},
		"a reply":                      {question: question1, reply: all, transcript: "{}", want: []string{resume, conversationUUID, "The developer replied on the issue to your question (question-1):\n\nAll"}},
		"a restart after that reply":   {question: question1, reply: all, transcript: `{"text": "your question (question-1)"}`, want: []string{resume, conversationUUID, restartedPrompt}},
		"the same reply to a next one": {question: "question-2", reply: all, transcript: `{"text": "your question (question-1)"}`, want: []string{resume, conversationUUID, "The developer replied on the issue to your question (question-2):\n\nAll"}},
	}
	for name, test := range cases {
		t.Run(name, func(t *testing.T) {
			config := t.TempDir()
			if test.transcript != "" {
				write(t, config, "projects/-workspaces-app-12/"+conversationUUID+".jsonl", test.transcript)
			}
			conversation := &Conversation{ID: conversationUUID, LastQuestion: test.question, Reply: test.reply}
			arguments, err := conversation.ClaudeArguments(config, "session")
			must(t, err)
			if !slices.Equal(arguments[4:], test.want) {
				t.Errorf("Claude Code starts with %q", arguments[4:])
			}
		})
	}
}

func TestTrustsTheWorkspaceAndKeepsTheRest(t *testing.T) {
	config := t.TempDir()
	write(t, config, ".claude.json", `{"userID": 12345678901234567890, "projects": {"/workspaces/other": {"a": 1}, "/workspaces/app-12": {"b": 2}}}`)
	must(t, TrustWorkspace(config, "/workspaces/app-12"))
	text, err := os.ReadFile(filepath.Join(config, ".claude.json"))
	must(t, err)
	got := map[string]json.RawMessage{}
	must(t, json.Unmarshal(text, &got))
	projects := map[string]map[string]any{}
	must(t, json.Unmarshal(got["projects"], &projects))
	if string(got["userID"]) != "12345678901234567890" || projects["/workspaces/other"]["a"] != 1.0 || projects["/workspaces/app-12"]["b"] != 2.0 {
		t.Errorf("something got lost: %s", text)
	}
	if projects["/workspaces/app-12"]["hasTrustDialogAccepted"] != true {
		t.Errorf("the workspace is not trusted: %s", text)
	}
	if _, err := os.Stat(filepath.Join(config, ".claude.json.lock")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the lock is still there: %v", err)
	}
}

func TestHandsTheQuestionOverWithoutTokens(t *testing.T) {
	input := &HookInput{}
	must(t, json.Unmarshal([]byte(`{"tool_use_id": "toolu_1", "tool_input": {"questions": [{"question": "Which orders?", "header": "Orders", "multiSelect": true,
		"options": [{"label": "All", "description": "see sk-secret"}]}]}}`), input))
	conversation := &Conversation{ID: conversationUUID, Session: sessionID}
	question := conversation.Question(input, []string{"", "sk-secret"})
	if item := question.Spec.Questions[0]; item.Question != "Which orders?" || !item.MultiSelect || item.Options[0].Description != "see [token]" {
		t.Errorf("the question is %+v", item)
	}

	attempts := 0
	var body, authorization string
	host := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if attempts++; attempts == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		sent, _ := io.ReadAll(r.Body)
		body, authorization = r.URL.Path+" "+string(sent), r.Header.Get("Authorization")
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write(sent)
	}))
	t.Cleanup(host.Close)
	credentials := t.TempDir()
	write(t, credentials, "token", "session-token")
	write(t, credentials, "ca.crt", string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: host.Certificate().Raw})))
	api := HostAPI{Address: host.URL, Credentials: credentials}
	must(t, api.Create(t.Context(), question))
	if !strings.HasPrefix(body, "/apis/agentbox.novibe.org/v1alpha1/namespaces/default/questions {") || !strings.Contains(body, `"issue":"app-12"`) {
		t.Errorf("the host got %s", body)
	}
	if authorization != "Bearer session-token" {
		t.Errorf("the host got the identity %q", authorization)
	}
}

func TestGivesUpWhenTheHostRefuses(t *testing.T) {
	resource := schema.GroupResource{Resource: "questions"}
	if isHostAway(apierrors.NewForbidden(resource, "question", errors.New("no"))) {
		t.Error("it asks again although the host refused")
	}
	if !isHostAway(errors.New("connection refused")) || !isHostAway(apierrors.NewInternalError(errors.New("starting"))) {
		t.Error("it gives up while the host restarts")
	}
}

func TestTrustsTheWorkspaceWithoutEarlierProjects(t *testing.T) {
	config := t.TempDir()
	write(t, config, ".claude.json", `{"projects": null}`)
	must(t, TrustWorkspace(config, "/workspaces/app-12"))
}

func TestFitsALongQuestionWithoutAnyToken(t *testing.T) {
	input := &HookInput{}
	input.ToolInput.Questions = []agentboxv1alpha1.QuestionItem{{
		Question: "ghs_16C7e42F292c6912E7 and sk-ant-oat01-abc_D-9: " + strings.Repeat("ü", 5000),
		Options:  []agentboxv1alpha1.QuestionOption{{Label: strings.Repeat("l", 5000), Description: strings.Repeat("d", 5000)}},
	}}
	item := (&Conversation{}).Question(input, nil).Spec.Questions[0]
	if !strings.HasPrefix(item.Question, "[token] and [token]: ü") {
		t.Errorf("the question starts with %.60q", item.Question)
	}
	option := item.Options[0]
	if len([]rune(item.Question)) != 2048 || len(option.Label) != 200 || len(option.Description) != 1000 {
		t.Errorf("the question has %d characters, its option %d and %d", len([]rune(item.Question)), len(option.Label), len(option.Description))
	}
}

func TestKeepsQuestionsUntilTheTurnHasEnded(t *testing.T) {
	pending := PendingQuestions{Dir: filepath.Join(t.TempDir(), "questions")}
	if questions, err := pending.InOrder(); err != nil || len(questions) != 0 {
		t.Fatalf("before any question: %v, %v", questions, err)
	}
	for _, id := range []string{"toolu_2", "toolu_1"} {
		must(t, pending.Save((&Conversation{Session: sessionID}).Question(&HookInput{ToolUseID: id}, nil)))
	}
	questions, err := pending.InOrder()
	must(t, err)
	if len(questions) != 2 || questions[0].Name != (&Conversation{}).Question(&HookInput{ToolUseID: "toolu_2"}, nil).Name || questions[0].Spec.Issue != sessionID {
		t.Errorf("the questions are %v", questions)
	}
	must(t, pending.Remove(questions[0]))
	if left, err := pending.InOrder(); err != nil || len(left) != 1 || left[0].Name != questions[1].Name {
		t.Errorf("after the first was handed over: %v, %v", left, err)
	}
	must(t, pending.Clear())
	if questions, err := pending.InOrder(); err != nil || len(questions) != 0 {
		t.Errorf("after the handover: %v, %v", questions, err)
	}
}

func TestASubagentAtWorkIsActivity(t *testing.T) {
	config := t.TempDir()
	transcript := filepath.Join(config, conversationUUID+".jsonl")
	if last, err := LastActivity(transcript); err != nil || !last.IsZero() {
		t.Errorf("without a transcript: %v, %v", last, err)
	}
	write(t, config, conversationUUID+".jsonl", "{}")
	write(t, config, conversationUUID+"/subagents/agent-1.jsonl", "{}")
	started, worked := time.Now().Add(-time.Hour).Truncate(time.Second), time.Now().Add(-time.Minute).Truncate(time.Second)
	must(t, os.Chtimes(transcript, started, started))
	must(t, os.Chtimes(filepath.Join(config, conversationUUID, "subagents", "agent-1.jsonl"), worked, worked))
	last, err := LastActivity(transcript)
	must(t, err)
	if !last.Equal(worked) {
		t.Errorf("the last activity was at %s, not %s", last, worked)
	}
}
