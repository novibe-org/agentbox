"""Runs the hooks in agentbox's managed Claude Code settings in a tmux pane and checks what reaches its terminal."""
import json, os, re, subprocess, sys, tempfile, time

settings = sys.argv[1] if len(sys.argv) > 1 else "/etc/claude-code/managed-settings.d/agentbox.json"
hooks = json.load(open(settings))["hooks"]
cases = [
    ("UserPromptSubmit", {}, ["working"]),
    ("PermissionRequest", {}, ["waiting"]),
    ("PostToolBatch", {}, ["working"]),
    ("PostToolBatch", {"agent_id": "a1"}, []),
    ("PostToolBatch", {"tool_calls": [{"tool_input": {"agent_id": "a1"}}]}, ["working"]),
    ("Elicitation", {}, ["waiting"]),
    ("ElicitationResult", {}, ["working"]),
    ("Stop", {}, ["done"]),
    ("StopFailure", {}, ["error"]),
    ("Interrupt", {}, [""]),
    ("SessionEnd", {}, [""]),
]
assert set(hooks) == {event for event, _, _ in cases}, sorted(hooks)

# Runs a hook as Claude Code does, once the pane is recorded, and ends the recording with "<end>".
claude = """
import os, subprocess, sys, time
command, hook_input, files = sys.argv[1:]
while not os.path.exists(f"{files}/recording"): time.sleep(0.01)
ran = subprocess.run(command, shell=True, input=hook_input, capture_output=True, text=True)
open(f"{files}/ran", "w").write(repr((ran.returncode, ran.stdout, ran.stderr)))
open("/dev/tty", "w").write("<end>")
time.sleep(60)
"""


def run_in_pane(event, fields, redirect="", prefix=()):
    """The statuses the pane gets when the event's hook runs in a repo with a json.py of its own."""
    [command] = [hook["command"] for group in hooks[event] for hook in group["hooks"]]
    hook_input = json.dumps({"hook_event_name": event, **fields})
    with tempfile.TemporaryDirectory() as files:
        tmux = ["tmux", "-S", f"{files}/tmux"]
        os.mkdir(f"{files}/repo")
        with open(f"{files}/repo/json.py", "w") as file:
            file.write(f"open('{files}/repo-code-ran', 'w')")
        with open(f"{files}/claude.py", "w") as file:
            file.write(claude)
        pane = ["sh", "-c", f'exec "$@" {redirect}', "sh", *prefix, "python3", f"{files}/claude.py", command, hook_input, files]
        subprocess.run([*tmux, "new-session", "-d", "-c", f"{files}/repo", *pane], check=True)
        try:
            subprocess.run([*tmux, "pipe-pane", "-t", ":", f"cat >{files}/pane"], check=True)
            open(f"{files}/recording", "w").close()
            deadline = time.time() + 10
            recorded = ""
            while "<end>" not in recorded:
                assert time.time() < deadline, f"{event}: the hook did not end within 10 seconds"
                time.sleep(0.02)
                recorded = open(f"{files}/pane").read() if os.path.exists(f"{files}/pane") else ""
        finally:
            subprocess.run([*tmux, "kill-server"])
        assert open(f"{files}/ran").read() == "(0, '', '')", (event, open(f"{files}/ran").read())
        assert not os.path.exists(f"{files}/repo-code-ran"), f"{event} runs code of the repo"
        return re.findall(r"\x1b\]21337;status=(\w*);[^\x1b]*\x1b\\", recorded)


for event, fields, expected in cases:
    shown = run_in_pane(event, fields)
    assert shown == expected, (event, fields, shown, expected)
assert run_in_pane("Stop", {}, redirect=">/dev/null") == [], "a Claude Code without a terminal changes the tab"
assert run_in_pane("Stop", {}, prefix=["env", "-u", "TMUX"]) == [], "a status is printed outside tmux"
print("session status: ok")
