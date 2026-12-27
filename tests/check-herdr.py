"""Optional integration test. Use only the temporary directory made by host.test.mjs."""
import json
import os
from pathlib import Path
import sys

root, home, agent, phase = sys.argv[1:]
home = Path(home)
sys.path.insert(0, str(Path(root) / "mac/bridge"))
os.environ["HERDR_LINK_CODEX_ROOTS"] = os.environ["HERDR_LINK_AGY_ROOTS"] = str(home)
from crews import Reader

reader = Reader((agent, "garden"))
crew, counts = reader.read()
assert len(crew["workers"]) == 1 and counts[phase] == 1, (crew, counts)
worker = crew["workers"][0]
assert worker["backend"] == "claude" and worker["task"] == "Inspect parser", worker
assert crew["run"]["mode"] == "pair" and crew["run"]["criteria"] == 2
detail = reader.detail(worker["id"])
if phase == "waiting":
    assert worker["question"] == "Decision?" and detail["report"] is None
else:
    assert worker["round"] == 2 and worker["verdict"] == "accepted"
    assert crew["run"]["closed"] == "passed"
    assert detail["report"]["summary"].startswith("Resumed ")
    assert detail["report"]["checks"] == 0
for wrong in [(agent, "other"), ("codex" if agent == "agy" else "agy", "garden")]:
    other = Reader(wrong)
    assert not other.read()[0]["workers"]
    assert not other.detail(worker["id"])["log"]
    other.close()
reader.close()
frames = [dict(type="crew", id="term_a", **crew),
          dict(type="crew.detail", id="term_a", worker=worker["id"], nonce="test", **detail)]
encoded = json.dumps(frames, ensure_ascii=False)
assert "instructions" not in encoded and "IPC_TOKEN" not in encoded
if dest := os.getenv("FUGATO_TEST_FRAMES"):
    (Path(dest) / (agent + "-" + phase + ".json")).write_text(encoded)
print(agent, phase, worker["backend"], "round", worker["round"], "Herdr v2 OK")
