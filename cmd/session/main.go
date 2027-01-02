package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/novibe-org/agentbox/internal/session"
)

const (
	program          = "/usr/local/share/agentbox/session"
	claude           = "/usr/local/share/agentbox/bin/claude"
	conversationFile = "/usr/local/share/agentbox/conversation.json"
	credentials      = "/agentbox/kubernetes"
)

var tokens = []string{"/agentbox/claude-token/token", "/agentbox/github-token/token"}

func main() {
	commands := map[string]func() error{"conversation": printConversation, "start": startClaude, "ask": ask}
	if len(os.Args) != 2 || commands[os.Args[1]] == nil {
		fmt.Fprintln(os.Stderr, "usage: session conversation|start|ask")
		os.Exit(2)
	}
	if err := commands[os.Args[1]](); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func printConversation() error {
	api := "https://" + net.JoinHostPort(os.Getenv("KUBERNETES_SERVICE_HOST"), os.Getenv("KUBERNETES_SERVICE_PORT"))
	conversation, err := session.CurrentConversation(os.Getenv("SESSION_ID"), "/workspaces", "/agentbox", api)
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(conversation)
}

func startClaude() error {
	conversation, err := session.ReadConversation(conversationFile)
	if err != nil {
		return err
	}
	claudeConfig := os.Getenv("CLAUDE_CONFIG_DIR")
	if err := session.TrustWorkspace(claudeConfig, conversation.Workspace); err != nil {
		fmt.Fprintf(os.Stderr, "Claude Code will ask whether to trust %s: %v\n", conversation.Workspace, err)
	}
	arguments, err := conversation.ClaudeArguments(claudeConfig, program+" ask")
	if err != nil {
		return err
	}
	if err := os.Chdir(conversation.Workspace); err != nil {
		return err
	}
	return syscall.Exec(claude, append([]string{filepath.Base(claude)}, arguments...), os.Environ())
}

func ask() error {
	if isAttended() {
		return nil
	}
	input := &session.HookInput{}
	if err := json.NewDecoder(os.Stdin).Decode(input); err != nil {
		return fmt.Errorf("reading Claude Code's question: %w", err)
	}
	conversation, err := session.ReadConversation(conversationFile)
	if err != nil {
		return err
	}
	secrets, err := readSecrets()
	if err != nil {
		return err
	}
	if err := conversation.HandOver(context.Background(), conversation.Question(input, secrets), credentials); err != nil {
		return fmt.Errorf("handing the question over: %w", err)
	}
	decision, err := session.EndTurn()
	if err != nil {
		return err
	}
	_, err = os.Stdout.Write(decision)
	return err
}

func isAttended() bool {
	if os.Getenv("TMUX") == "" {
		return true
	}
	terminals, err := exec.Command("tmux", "list-clients").Output()
	return err == nil && len(terminals) > 0
}

func readSecrets() ([]string, error) {
	var secrets []string
	for _, path := range tokens {
		token, err := os.ReadFile(path)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		secrets = append(secrets, strings.TrimSpace(string(token)))
	}
	return secrets, nil
}
