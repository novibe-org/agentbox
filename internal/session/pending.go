package session

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	agentboxv1alpha1 "github.com/novibe-org/agentbox/api/v1alpha1"
)

const everyQuestion = "*.json"

type PendingQuestions struct {
	Dir string
}

func (p *PendingQuestions) Save(question *agentboxv1alpha1.Question) error {
	if err := os.MkdirAll(p.Dir, 0o700); err != nil {
		return err
	}
	text, err := json.Marshal(question)
	if err != nil {
		return err
	}
	return replaceFile(filepath.Join(p.Dir, fmt.Sprintf("%d-%s.json", time.Now().UnixNano(), question.Name)), text)
}

func (p *PendingQuestions) InOrder() ([]*agentboxv1alpha1.Question, error) {
	files, err := filepath.Glob(filepath.Join(p.Dir, everyQuestion))
	if err != nil {
		return nil, err
	}
	questions := make([]*agentboxv1alpha1.Question, 0, len(files))
	for _, file := range files {
		text, err := readIfThere(file)
		if err != nil {
			return nil, err
		}
		if text == "" {
			continue
		}
		question := &agentboxv1alpha1.Question{}
		if err := json.Unmarshal([]byte(text), question); err != nil {
			return nil, fmt.Errorf("reading %s: %w", file, err)
		}
		questions = append(questions, question)
	}
	return questions, nil
}

func (p *PendingQuestions) Remove(question *agentboxv1alpha1.Question) error {
	return p.remove("*-" + question.Name + ".json")
}

func (p *PendingQuestions) Clear() error {
	return p.remove(everyQuestion)
}

func (p *PendingQuestions) remove(pattern string) error {
	files, err := filepath.Glob(filepath.Join(p.Dir, pattern))
	if err != nil {
		return err
	}
	for _, file := range files {
		if err := os.Remove(file); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	return nil
}

func LastActivity(transcript string) (time.Time, error) {
	var last time.Time
	note := func(path string, entry fs.DirEntry, err error) error {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil || entry.IsDir() {
			return err
		}
		info, err := entry.Info()
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err == nil && info.ModTime().After(last) {
			last = info.ModTime()
		}
		return err
	}
	ofSubagents := strings.TrimSuffix(transcript, ".jsonl")
	return last, errors.Join(filepath.WalkDir(transcript, note), filepath.WalkDir(ofSubagents, note))
}
