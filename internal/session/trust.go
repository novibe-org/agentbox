package session

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"
)

const (
	lockAttempts = 100
	lockPause    = 200 * time.Millisecond
	lockStale    = 10 * time.Second
)

func TrustWorkspace(claudeConfig, workspace string) error {
	path := filepath.Join(claudeConfig, ".claude.json")
	unlock, err := lockAsClaudeDoes(path)
	if err != nil {
		return err
	}
	defer unlock()
	text, err := readIfThere(path)
	if err != nil {
		return err
	}
	config, err := withTrusted(text, workspace)
	if err != nil {
		return fmt.Errorf("reading %s: %w", path, err)
	}
	trusted, err := json.MarshalIndent(config, "", "  ")
	if err != nil {
		return err
	}
	return replaceFile(path, trusted)
}

func withTrusted(text, workspace string) (map[string]json.RawMessage, error) {
	config, err := fields(json.RawMessage(text))
	if err != nil {
		return nil, err
	}
	projects, err := fields(config["projects"])
	if err != nil {
		return nil, err
	}
	project, err := fields(projects[workspace])
	if err != nil {
		return nil, err
	}
	project["hasTrustDialogAccepted"] = json.RawMessage("true")
	if projects[workspace], err = json.Marshal(project); err != nil {
		return nil, err
	}
	config["projects"], err = json.Marshal(projects)
	return config, err
}

func fields(text json.RawMessage) (map[string]json.RawMessage, error) {
	object := map[string]json.RawMessage{}
	if len(text) == 0 {
		return object, nil
	}
	if err := json.Unmarshal(text, &object); err != nil {
		return nil, err
	}
	if object == nil {
		return map[string]json.RawMessage{}, nil
	}
	return object, nil
}

func lockAsClaudeDoes(path string) (unlock func(), err error) {
	lock := path + ".lock"
	for range lockAttempts {
		err = os.Mkdir(lock, 0o700)
		if err == nil {
			return func() { _ = os.Remove(lock) }, nil
		}
		if !errors.Is(err, fs.ErrExist) {
			return nil, err
		}
		if held, statErr := os.Stat(lock); statErr == nil && time.Since(held.ModTime()) > lockStale {
			_ = os.Remove(lock)
		}
		time.Sleep(lockPause)
	}
	return nil, fmt.Errorf("locking %s: %w", path, err)
}
