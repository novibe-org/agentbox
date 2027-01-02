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
tmux = ["tmux", "-L", "session-status"]


def printed(event, fields, stdout="", tmux_env=True):
    """What the pane gets when a process in it, in Claude Code's place, runs the event's hook."""
    [command] = [hook["command"] for group in hooks[event] for hook in group["hooks"]]
    with tempfile.TemporaryDirectory() as dir:
        os.mkdir(f"{dir}/repo")
        with open(f"{dir}/repo/json.py", "w") as file:
            file.write(f"open('{dir}/repo-code-ran', 'w')")
        with open(f"{dir}/claude.py", "w") as file:
            file.write(f"""
import os, subprocess, time
time.sleep(0.2)
if not {tmux_env}: del os.environ["TMUX"]
ran = subprocess.run({command!r}, shell=True, input={json.dumps({"hook_event_name": event, **fields})!r}, capture_output=True, text=True)
open("{dir}/ran", "w").write(repr((ran.returncode, ran.stdout, ran.stderr)))
time.sleep(0.2)
""")
        subprocess.run([*tmux, "new-session", "-d", "-c", f"{dir}/repo", f"python3 {dir}/claude.py {stdout}", ";", "pipe-pane", f"cat >{dir}/pane"], check=True)
        while subprocess.run([*tmux, "has-session"], capture_output=True).returncode == 0:
            time.sleep(0.05)
        assert open(f"{dir}/ran").read() == "(0, '', '')", (event, open(f"{dir}/ran").read())
        assert not os.path.exists(f"{dir}/repo-code-ran"), f"{event} runs code of the repo"
        return re.findall(r"\x1b\]21337;status=(\w*);[^\x1b]*\x1b\\", open(f"{dir}/pane").read())


for event, fields, expected in cases:
    shown = printed(event, fields)
    assert shown == expected, (event, fields, shown, expected)
assert printed("Stop", {}, stdout=">/dev/null") == [], "a Claude Code without a terminal changes the tab"
assert printed("Stop", {}, tmux_env=False) == [], "a status is printed outside tmux"
print("session status: ok")
