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
	"syscall"
	"time"

	"github.com/novibe-org/agentbox/internal/session"
)

const (
	program          = "/usr/local/share/agentbox/session"
	claude           = "/usr/local/share/agentbox/bin/claude"
	conversationFile = "/usr/local/share/agentbox/conversation.json"
	credentials      = "/agentbox/kubernetes"

	handOverWhenQuietCommand = "hand-over-when-quiet"

	quiet      = 10 * time.Minute
	quietCheck = 15 * time.Second
)

var tokenFiles = []string{"/agentbox/claude-token/token", "/agentbox/github-token/token", credentials + "/token"}

func main() {
	commands := map[string]func() error{
		"conversation": printConversation, "start": startClaude,
		session.AskCommand: ask, session.EndTurnCommand: endTurn, handOverWhenQuietCommand: handOverWhenQuiet,
	}
	if len(os.Args) < 2 || commands[os.Args[1]] == nil {
		fmt.Fprintln(os.Stderr, "usage: session conversation|start|ask|end-turn|hand-over-when-quiet <transcript>")
		os.Exit(2)
	}
	if err := commands[os.Args[1]](); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func printConversation() error {
	api := "https://" + net.JoinHostPort(os.Getenv("KUBERNETES_SERVICE_HOST"), os.Getenv("KUBERNETES_SERVICE_PORT"))
	conversation, err := session.LoadOrCreateConversation(os.Getenv("SESSION_ID"), "/workspaces", "/agentbox", api)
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
	pending, err := pendingQuestions()
	if err != nil {
		return err
	}
	if err := pending.Clear(); err != nil {
		return err
	}
	claudeConfig := os.Getenv("CLAUDE_CONFIG_DIR")
	if err := session.TrustWorkspace(claudeConfig, conversation.Workspace); err != nil {
		fmt.Fprintf(os.Stderr, "Claude Code will ask whether to trust %s: %v\n", conversation.Workspace, err)
	}
	arguments, err := conversation.ClaudeArguments(claudeConfig, program)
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
	input, err := readHookInput()
	if err != nil {
		return err
	}
	conversation, err := session.ReadConversation(conversationFile)
	if err != nil {
		return err
	}
	secrets, err := session.ReadSecrets(tokenFiles)
	if err != nil {
		return err
	}
	pending, err := pendingQuestions()
	if err != nil {
		return err
	}
	question := conversation.Question(input, secrets)
	if err := pending.Save(question); err != nil {
		return fmt.Errorf("keeping the question: %w", err)
	}
	if err := startInBackground(handOverWhenQuietCommand, input.TranscriptPath); err != nil {
		return errors.Join(err, pending.Remove(question))
	}
	return printDecision(session.DenyDecision())
}

func endTurn() error {
	input, err := readHookInput()
	if err != nil {
		return err
	}
	pending, err := pendingQuestions()
	if err != nil {
		return err
	}
	questions, err := pending.InOrder()
	if err != nil || len(questions) == 0 {
		return err
	}
	if isAttended() {
		if err := pending.Clear(); err != nil {
			return err
		}
		return printDecision(session.AskAgainDecision())
	}
	if len(input.BackgroundTasks) > 0 {
		return nil
	}
	return handOver(pending)
}

func handOverWhenQuiet() error {
	if len(os.Args) != 3 {
		return errors.New("the transcript is missing")
	}
	transcript := os.Args[2]
	pending, err := pendingQuestions()
	if err != nil {
		return err
	}
	for ; ; time.Sleep(quietCheck) {
		questions, err := pending.InOrder()
		if err != nil || len(questions) == 0 {
			return err
		}
		last, err := session.LastActivity(transcript)
		if err != nil {
			return err
		}
		if time.Since(last) < quiet || isAttended() {
			continue
		}
		if err := handOver(pending); err != nil {
			fmt.Fprintln(os.Stderr, err)
		}
	}
}

func handOver(pending *session.PendingQuestions) error {
	conversation, err := session.ReadConversation(conversationFile)
	if err != nil {
		return err
	}
	questions, err := pending.InOrder()
	if err != nil {
		return err
	}
	host := session.HostAPI{Address: conversation.KubernetesAPI, Credentials: credentials}
	for _, question := range questions {
		if err := host.Create(context.Background(), question); err != nil {
			return fmt.Errorf("handing the question over: %w", err)
		}
		if err := pending.Remove(question); err != nil {
			return err
		}
	}
	return nil
}

func pendingQuestions() (*session.PendingQuestions, error) {
	home, err := os.UserHomeDir()
	return &session.PendingQuestions{Dir: filepath.Join(home, ".agentbox-questions")}, err
}

func startInBackground(arguments ...string) error {
	command := exec.Command(program, arguments...)
	command.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	return command.Start()
}

func readHookInput() (*session.HookInput, error) {
	input := &session.HookInput{}
	if err := json.NewDecoder(os.Stdin).Decode(input); err != nil {
		return nil, fmt.Errorf("reading what Claude Code says: %w", err)
	}
	return input, nil
}

func printDecision(decision []byte, err error) error {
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
