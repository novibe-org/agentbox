package session

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"k8s.io/apimachinery/pkg/util/uuid"
)

const (
	QuestionFile = "question"
	ReplyFile    = "reply.md"
)

type Conversation struct {
	ID            string `json:"id"`
	Session       string `json:"session"`
	Workspace     string `json:"workspace"`
	KubernetesAPI string `json:"kubernetesAPI"`
	LastQuestion  string `json:"lastQuestion"`
	Reply         string `json:"reply"`
}

func LoadOrCreateConversation(session, workspaces, setup, kubernetesAPI string) (*Conversation, error) {
	id, err := readOrCreateID(filepath.Join(workspaces, "."+session+"-conversation"))
	if err != nil {
		return nil, err
	}
	question, err := readIfThere(filepath.Join(setup, QuestionFile))
	if err != nil {
		return nil, err
	}
	reply, err := readIfThere(filepath.Join(setup, ReplyFile))
	if err != nil {
		return nil, err
	}
	return &Conversation{
		ID: id, Session: session, Workspace: filepath.Join(workspaces, session),
		KubernetesAPI: kubernetesAPI, LastQuestion: question, Reply: reply,
	}, nil
}

func readOrCreateID(path string) (string, error) {
	id, err := readIfThere(path)
	if err != nil || id != "" {
		return id, err
	}
	id = string(uuid.NewUUID())
	return id, replaceFile(path, []byte(id))
}

func ReadConversation(path string) (*Conversation, error) {
	text, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	conversation := &Conversation{}
	if err := json.Unmarshal(text, conversation); err != nil {
		return nil, fmt.Errorf("reading %s: %w", path, err)
	}
	return conversation, nil
}

func readIfThere(path string) (string, error) {
	text, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	return strings.TrimSpace(string(text)), err
}

func replaceFile(path string, text []byte) error {
	written, err := os.CreateTemp(filepath.Dir(path), filepath.Base(path)+".*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(written.Name()) }()
	_, writeErr := written.Write(text)
	if err := errors.Join(writeErr, written.Close()); err != nil {
		return err
	}
	return os.Rename(written.Name(), path)
}
